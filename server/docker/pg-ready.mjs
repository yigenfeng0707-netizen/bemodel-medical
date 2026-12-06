// 外部 PostgreSQL 就绪探测（R5-1/R5-2）：生产镜像不含 psql，改用应用自带的 pg 驱动。
// 连接参数显式传入（显式配置优先于 libpq 风格环境变量），SSL 行为与 src/config.js 保持一致：
// PG_SSL=true 启用 SSL；PG_SSL_ROOT_CERT 提供平台根证书（PEM 文本）时校验证书链，否则不校验（兼容托管/自签）。
import pg from 'pg';

const database = process.argv[2] || process.env.PG_ADMIN_DB || 'postgres';
const ssl = /^(true|1)$/i.test(process.env.PG_SSL || '')
  ? (process.env.PG_SSL_ROOT_CERT
      ? { rejectUnauthorized: true, ca: process.env.PG_SSL_ROOT_CERT }
      : { rejectUnauthorized: false })
  : false;
const client = new pg.Client({
  host: process.env.PG_HOST || '127.0.0.1',
  port: parseInt(process.env.PG_PORT || '5432', 10),
  user: process.env.PG_USER || 'bemodel',
  password: process.env.PG_PASSWORD || 'bemodel',
  database,
  ssl,
  connectionTimeoutMillis: 5000,
});
const t0 = Date.now();
try {
  await client.connect();
  await client.query('SELECT 1');
  console.log(`[pg-ready] ${database} ok (${Date.now() - t0}ms)`);
  process.exit(0);
} catch (err) {
  console.error(`[pg-ready] ${database} fail: ${err.message}`);
  process.exit(1);
}
