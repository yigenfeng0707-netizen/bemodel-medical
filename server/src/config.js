import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from './logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 可选 .env 加载（与原版 spring.config.import optional:file:.env.properties 对应）
function loadDotEnv() {
  for (const p of [path.resolve(__dirname, '../../.env'), path.resolve(__dirname, '../.env'), path.resolve(__dirname, '../../..', '.env')]) {
    try {
      if (fs.existsSync(p)) {
        for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
          const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
          if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
        }
      }
    } catch { /* ignore */ }
  }
}
loadDotEnv();

const env = process.env;
const isProd = env.NODE_ENV === 'production';

// ---------- PostgreSQL 连接配置（魔搭容器内自装 / 阿里云 RDS 通用） ----------
const pgConn = {
  host: env.PG_HOST || '127.0.0.1',
  port: parseInt(env.PG_PORT || '5432', 10),
  user: env.PG_USER || 'bemodel',
  password: env.PG_PASSWORD || 'bemodel',
};
// 外部托管 PG（Neon / RDS 等）通常强制 SSL：PG_SSL=true 时启用（R5-2）。
// PG_SSL_ROOT_CERT 提供平台根证书（PEM 文本，经空间 Secret 注入；多行内容不能写进 .env，逐行解析会破坏 PEM）时
// 校验服务端证书链（rejectUnauthorized: true）；未提供时退回不校验（兼容托管/自签），并记 warn 提醒补配。
if (env.PG_SSL === 'true' || env.PG_SSL === '1') {
  if (env.PG_SSL_ROOT_CERT) {
    pgConn.ssl = { rejectUnauthorized: true, ca: env.PG_SSL_ROOT_CERT };
  } else {
    pgConn.ssl = { rejectUnauthorized: false };
    logger.warn('PG_SSL enabled without PG_SSL_ROOT_CERT: database certificate chain is NOT verified', { env: 'PG_SSL_ROOT_CERT' });
  }
}
// 测试隔离：DATA_DIR 存在时，为平台库与各业务库追加测试后缀，避免多套件互相污染
const testSuffix = env.DATA_DIR ? '_' + path.basename(env.DATA_DIR).replace(/[^A-Za-z0-9_]/g, '_') : '';
// 平台元数据库名
const platformDb = (env.PG_PLATFORM_DB || 'bemodel_platform') + testSuffix;
// 各业务数据源对应的 database 名（裸表名天然隔离，与原 SQLite 多文件语义一致）
const demoDbs = {
  DS_HIS: 'bemodel_his' + testSuffix,
  DS_LIS: 'bemodel_lis' + testSuffix,
  DS_CHARGE: 'bemodel_charge' + testSuffix,
  DS_PHARMACY: 'bemodel_pharmacy' + testSuffix,
  DS_OPD: 'bemodel_opd' + testSuffix,
  DS_EMR: 'bemodel_emr' + testSuffix,
  DS_PACS: 'bemodel_pacs' + testSuffix,
  DS_NURSE: 'bemodel_nurse' + testSuffix,
  DS_MATERIAL: 'bemodel_material' + testSuffix,
  DS_LAB: 'bemodel_lab' + testSuffix,
};

// ---------- 密钥强制校验（生产环境缺失即拒绝启动） ----------
function requireEnv(name) {
  if (!env[name]) {
    logger.error('fatal: missing required env, refusing to start', { env: name });
    process.exit(1);
  }
}
if (isProd) {
  requireEnv('JWT_SECRET');
  requireEnv('APP_SECRET_KEY');
  requireEnv('PG_USER');
  requireEnv('PG_PASSWORD');
}

/**
 * trust proxy 配置（R3-2）。2026-12-06 经 /api/diag/xff 对线上实测：
 * 魔搭网关整体覆盖 X-Forwarded-For 与 X-Real-IP（客户端伪造的头被丢弃），链路为
 * 「客户端 → 内网跳（172.16/12 段）→ CGNAT 跳（100.64/10 段）→ 容器（socket 对端 21.0.0.1）」。
 * 按网段信任而非固定跳数：内网跳数量变化时仍能取到真实客户端 IP；设错只会「少信」——
 * 退化为所有用户共用一个限流桶（限流变粗），不会把伪造头当真。
 * TRUST_PROXY 覆盖：false/0 关闭；正整数按跳数；逗号分隔的网段/IP/预定义名按列表。
 */
export function parseTrustProxy(value) {
  const v = String(value ?? '').trim();
  if (!v) return ['loopback', 'linklocal', 'uniquelocal', '100.64.0.0/10', '21.0.0.1'];
  if (v === 'false' || v === '0') return false;
  if (v === 'true') throw new Error('TRUST_PROXY=true 会信任任意伪造的 X-Forwarded-For，拒绝启动；请用网段列表或跳数');
  const n = Number(v);
  if (Number.isInteger(n) && n > 0) return n;
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

// 生产环境拒绝 CORS 通配放行（魔搭空间 Secrets 遗留的 "*" 优先级高于 CI 注入 .env，
// 代码级兜底强制清空——前端由后端同源托管，无需跨域）
export function sanitizeCorsOrigins(list, prod) {
  const out = [...list];
  if (prod && out.includes('*')) {
    logger.error('CORS_ORIGINS contains "*", refusing wildcard in production; CORS disabled', {});
    out.length = 0;
  }
  return out;
}

export const config = {
  env: env.NODE_ENV || 'development',
  isProd,
  port: parseInt(env.PORT || '7860', 10), // 魔搭占用 8080，默认 7860
  host: env.HOST || '0.0.0.0', // 容器内须监听 0.0.0.0
  // 构建标识：CI 经 server/.env 注入 BUILD_SHA，/api/health 原样返回；本地运行为空串
  buildSha: (env.BUILD_SHA || '').trim(),

  // 反向代理信任链（R3-2，见 parseTrustProxy 注释的线上实测结论）
  trustProxy: parseTrustProxy(env.TRUST_PROXY),

  // PostgreSQL
  pg: { ...pgConn, platformDb, demoDbs, adminDb: env.PG_ADMIN_DB || 'postgres' },

  // 密钥（生产强制，开发/测试用默认）
  jwtSecret: env.JWT_SECRET || 'bemodel-dev-jwt-secret-do-not-use-in-prod',
  appSecretKey: env.APP_SECRET_KEY || 'bemodel-dev-app-secret-do-not-use-in-prod',

  // LLM 网关：主备双端点（DEEPSEEK_* 为兼容原版的别名）
  llm: {
    primary: {
      name: 'primary',
      baseUrl: env.LLM_BASE_URL || env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
      apiKey: env.LLM_API_KEY || env.DEEPSEEK_API_KEY || '',
      model: env.LLM_MODEL || env.DEEPSEEK_MODEL || 'deepseek-chat',
    },
    backup: {
      name: 'backup',
      baseUrl: env.LLM_BACKUP_BASE_URL || env.DEEPSEEK_BACKUP_BASE_URL || '',
      apiKey: env.LLM_BACKUP_API_KEY || env.DEEPSEEK_BACKUP_API_KEY || '',
      model: env.LLM_BACKUP_MODEL || env.DEEPSEEK_BACKUP_MODEL || '',
    },
    timeoutSeconds: parseInt(env.LLM_TIMEOUT_SECONDS || '60', 10),
    maxTokens: parseInt(env.LLM_MAX_TOKENS || '4096', 10),
    callTimeouts: { MAPPING_SUGGEST: 240000, LAB_A: 180000, LAB_B: 180000 },
    callMaxTokens: { LAB_A: 8192, LAB_B: 8192 },
    failureThreshold: 2, cooldownMs: 5 * 60 * 1000,
  },

  embedding: {
    baseUrl: env.EMBEDDING_BASE_URL || 'http://localhost:11434/v1',
    model: env.EMBEDDING_MODEL || 'bge-m3',
    apiKey: env.EMBEDDING_API_KEY || '',
    timeoutMs: parseInt(env.EMBEDDING_TIMEOUT_MS || '3000', 10),
  },

  // 问数场景数据源白名单（空 = 不过滤）。复现版默认放开九库演示环境
  semanticSceneDs: (env.SEMANTIC_SCENE_DS || 'DS_HIS,DS_LIS,DS_CHARGE,DS_PHARMACY,DS_EMR,DS_PACS,DS_OPD,DS_NURSE,DS_MATERIAL')
    .split(',').map(s => s.trim()).filter(Boolean),

  chunk: { size: 500, overlap: 50 },
  mapping: { llmBatchSize: 25, topKConcepts: 25, llmBudgetSeconds: 280 },
  proposalTopN: 10,
  inspectIntervalMs: 30 * 60 * 1000,
  reconcileIntervalMs: 24 * 3600 * 1000,
  auditRetentionDays: parseInt(env.AUDIT_RETENTION_DAYS || '90', 10),

  // 前端静态资源目录（由后端托管，魔搭/阿里云同镜像）
  webDist: env.WEB_DIST || path.resolve(__dirname, '../../web/dist'),

  // MCP 端点 API Key（缺失则拒绝访问）
  mcpApiKey: env.MCP_API_KEY || '',

  // 转发链诊断端点的令牌（未配置时该端点不存在）；用于实测反向代理对客户端地址头的改写，确定 trust proxy 的跳数
  diagToken: (env.DIAG_TOKEN || '').trim(),

  // 跨域白名单（生产收紧；通配符在会被强制拒绝，防止 Secrets 误配全放行）
  corsOrigins: sanitizeCorsOrigins(
    (env.CORS_ORIGINS || (isProd ? '' : 'http://localhost:5173')).split(',').map(s => s.trim()).filter(Boolean),
    isProd,
  ),
}
