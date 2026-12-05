// 连接池参数：生产池带空闲保留与超时；测试进程与一次性连接池的行为分别验证。
// 末尾两个用例连真实 PostgreSQL，验证超时参数确实被驱动执行（CI 与本地测试环境都提供 PG）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poolOptions, createPool } from '../src/pg.js';
import { config } from '../src/config.js';

// 显式传空值，避免默认参数去读进程环境里的 PG_* 而受环境影响
const opts = (o) => ({ poolMax: '', idleMs: '', connectTimeoutMs: '', queryTimeoutMs: '', ...o });

test('poolOptions: 生产环境的长期缓存池——上限 5，空闲连接保留 60s，拿连接 10s、单条查询 120s 超时', () => {
  assert.deepEqual(poolOptions(opts({ isTest: false, longLived: true })), {
    max: 5, idleTimeoutMillis: 60000, connectionTimeoutMillis: 10000, query_timeout: 120000,
  });
});

test('poolOptions: 测试进程——上限 2，其余沿用驱动默认（不设空闲保留与超时）', () => {
  assert.deepEqual(poolOptions(opts({ isTest: true, longLived: true })), { max: 2 });
});

test('poolOptions: 一次性连接池（未知库、启动建库）——空闲沿用驱动默认 10s，超时照常生效', () => {
  assert.deepEqual(poolOptions(opts({ isTest: false, longLived: false })), {
    max: 5, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000, query_timeout: 120000,
  });
});

test('poolOptions: PG_POOL_MAX / PG_IDLE_TIMEOUT_MS / PG_CONNECT_TIMEOUT_MS / PG_QUERY_TIMEOUT_MS 可覆盖', () => {
  assert.deepEqual(poolOptions({ isTest: false, longLived: true, poolMax: '8', idleMs: '120000', connectTimeoutMs: '3000', queryTimeoutMs: '60000' }), {
    max: 8, idleTimeoutMillis: 120000, connectionTimeoutMillis: 3000, query_timeout: 60000,
  });
  // 测试进程下池上限的覆盖同样生效
  assert.deepEqual(poolOptions({ isTest: true, longLived: true, poolMax: '3', idleMs: '' }), { max: 3 });
});

test('poolOptions: 省略参数时取自进程环境（DATA_DIR 标记测试进程）', () => {
  const names = ['DATA_DIR', 'PG_POOL_MAX', 'PG_IDLE_TIMEOUT_MS', 'PG_CONNECT_TIMEOUT_MS', 'PG_QUERY_TIMEOUT_MS'];
  const saved = Object.fromEntries(names.map((k) => [k, process.env[k]]));
  for (const k of names) delete process.env[k];
  try {
    assert.deepEqual(poolOptions(), { max: 5, idleTimeoutMillis: 60000, connectionTimeoutMillis: 10000, query_timeout: 120000 });
    process.env.DATA_DIR = 'x';
    assert.deepEqual(poolOptions(), { max: 2 });
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('poolOptions: query_timeout 生效——卡住的查询按超时报错，连接池之后仍可用', async () => {
  const pool = createPool({ ...config.pg, database: config.pg.adminDb }, { isTest: false, queryTimeoutMs: '500' });
  try {
    const t0 = Date.now();
    await assert.rejects(pool.query('SELECT pg_sleep(3)'), /timeout/i);
    assert.ok(Date.now() - t0 < 2500, '不应等 pg_sleep 跑完才返回');
    // 超时的连接被池丢弃并新建，后续查询不受影响
    const res = await pool.query('SELECT 1 AS v');
    assert.deepEqual(res.rows, [{ v: 1 }]);
  } finally {
    await pool.end();
  }
});

test('poolOptions: connectionTimeoutMillis 生效——连接都被占用时，等待拿连接的请求按超时报错', async () => {
  const pool = createPool({ ...config.pg, database: config.pg.adminDb }, { isTest: false, poolMax: '1', connectTimeoutMs: '300' });
  try {
    const held = await pool.connect();
    const t0 = Date.now();
    await assert.rejects(pool.query('SELECT 1'), /timeout exceeded when trying to connect/);
    assert.ok(Date.now() - t0 < 2500);
    held.release();
    const res = await pool.query('SELECT 1 AS v');
    assert.deepEqual(res.rows, [{ v: 1 }]);
  } finally {
    await pool.end();
  }
});
