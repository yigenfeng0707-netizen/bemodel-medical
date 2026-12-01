import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { platform, ensureDatabases } from './db.js';
import { ok } from './common.js';
import { authRouter, requireAuth, authorize, seedUsers } from './auth.js';
import { llmRouter, llmEnabled } from './llm.js';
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
import { archRouter, searchRouter, noticeRouter, valueRouter, labRouter, simRouter, mcpHandler } from './misc.js';
import { seedDemoDbs } from './seed/demo.js';
import { seedPlatformData } from './seed/platform.js';
import { runInspect } from './misc.js';

export const app = express();
app.use(express.json({ limit: '20mb' }));

// ---------- 静态资源预压缩（构建期产出 .br/.gz） ----------
// 生产形态是「后端同端口托管前端」，前面没有 nginx 做压缩；
// 这里按 Accept-Encoding 优先返回预压缩副本，并把原始文件的 Content-Type 带上。
const PRECOMPRESSIBLE = /\.(js|mjs|css|html|svg|json|map|txt|xml|woff2?)$/i;
const MIME_BY_EXT = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
function precompressedAssets(root) {
  return (req, res, next) => {
    const ae = req.headers['accept-encoding'] || '';
    let urlPath;
    try { urlPath = decodeURIComponent(req.path); } catch { return next(); }
    if (!PRECOMPRESSIBLE.test(urlPath)) return next();
    const ext = path.extname(urlPath).toLowerCase();
    const candidates = [];
    if (/\bbr\b/.test(ae)) candidates.push('.br');
    if (/\bgzip\b/.test(ae)) candidates.push('.gz');
    for (const suffix of candidates) {
      const file = path.join(root, urlPath + suffix);
      // 防目录穿越：解析后必须仍在 root 内
      if (!path.resolve(file).startsWith(path.resolve(root))) continue;
      if (!fs.existsSync(file)) continue;
      res.setHeader('Content-Encoding', suffix.slice(1));
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Type', MIME_BY_EXT[ext] || 'application/octet-stream');
      // 内容哈希资源长缓存，其余短缓存
      if (urlPath.startsWith('/assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      else if (urlPath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      else res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.sendFile(file);
    }
    return next();
  };
}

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
app.use('/mcp', mcpHandler);

// 健康检查
app.get('/api/health', (req, res) => {
  res.json(ok({ status: 'up', llm: llmEnabled() ? 'configured' : 'degraded', time: new Date().toISOString() }));
});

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

  // 4. 托管前端静态资源（SPA history fallback）
  const webDist = config.webDist;
  if (fs.existsSync(webDist)) {
    // 4.1 预压缩产物优先（生产为后端同端口托管，无反向代理做 gzip）
    //     构建期由 web/scripts/precompress.mjs 生成 .br/.gz，服务端按 Accept-Encoding 择一返回
    app.use(precompressedAssets(webDist));
    // 4.2 内容哈希资源（/assets/*）可长期强缓存；其余走 express.static
    app.use('/assets', express.static(path.join(webDist, 'assets'), {
      maxAge: '365d', immutable: true,
    }));
    app.use(express.static(webDist, {
      maxAge: '1h',
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    }));
    // Express 5 不再支持 '*' 通配路由，用正则中间件实现 SPA history 回退
    app.get(/^(?!\/api\/|\/mcp).*/, (req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      const ae = req.headers['accept-encoding'] || '';
      const idx = path.join(webDist, 'index.html');
      for (const suffix of [/\bbr\b/.test(ae) ? '.br' : null, /\bgzip\b/.test(ae) ? '.gz' : null]) {
        if (!suffix) continue;
        const file = idx + suffix;
        if (!fs.existsSync(file)) continue;
        res.setHeader('Content-Encoding', suffix.slice(1));
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Type', MIME_BY_EXT['.html']);
        return res.sendFile(file);
      }
      res.sendFile(idx);
    });
    console.log(`[BeModel] 前端静态资源托管：${webDist}`);
  }

  // 5. 监听
  app.listen(config.port, config.host, () => {
    // 生产环境不打印演示账号密码，避免凭据进入平台日志
    const demoHint = config.isProd ? '' : '（演示账号 admin/admin123 · modeler/model123 · reviewer/reviewer123 · viewer/viewer123）';
    console.log(`[BeModel] 后端已启动 http://${config.host}:${config.port}${demoHint}`);
    console.log(`[BeModel] LLM 网关：${llmEnabled() ? '已配置（主备路由+熔断）' : '未配置 API Key，全链路规则/模板降级'}`);
  });
}

bootstrap().catch(err => {
  console.error('[BeModel] 启动失败：', err);
  process.exit(1);
});
