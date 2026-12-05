// 连接池参数：长期缓存的池保留空闲连接（境外库建连代价高），测试进程与一次性连接池沿用驱动默认
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poolOptions } from '../src/pg.js';

// 显式传空值，避免默认参数去读进程环境里的 PG_POOL_MAX / PG_IDLE_TIMEOUT_MS 而受环境影响
const opts = (o) => ({ poolMax: '', idleMs: '', ...o });

test('poolOptions: 生产环境的长期缓存池——上限 5，空闲连接保留 60s', () => {
  assert.deepEqual(poolOptions(opts({ isTest: false, longLived: true })), { max: 5, idleTimeoutMillis: 60000 });
});

test('poolOptions: 测试进程——上限 2，且不设空闲保留（沿用驱动默认，用完即断）', () => {
  assert.deepEqual(poolOptions(opts({ isTest: true, longLived: true })), { max: 2 });
});

test('poolOptions: 一次性连接池（未知库、启动建库）——不保留空闲连接', () => {
  assert.deepEqual(poolOptions(opts({ isTest: false, longLived: false })), { max: 5 });
});

test('poolOptions: PG_POOL_MAX / PG_IDLE_TIMEOUT_MS 可覆盖', () => {
  assert.deepEqual(poolOptions({ isTest: false, longLived: true, poolMax: '8', idleMs: '120000' }), { max: 8, idleTimeoutMillis: 120000 });
  // 测试进程下池上限的覆盖同样生效
  assert.deepEqual(poolOptions({ isTest: true, longLived: true, poolMax: '3', idleMs: '' }), { max: 3 });
});

test('poolOptions: 省略参数时取自进程环境（DATA_DIR 标记测试进程）', () => {
  const saved = { DATA_DIR: process.env.DATA_DIR, PG_POOL_MAX: process.env.PG_POOL_MAX, PG_IDLE_TIMEOUT_MS: process.env.PG_IDLE_TIMEOUT_MS };
  delete process.env.DATA_DIR; delete process.env.PG_POOL_MAX; delete process.env.PG_IDLE_TIMEOUT_MS;
  try {
    assert.deepEqual(poolOptions(), { max: 5, idleTimeoutMillis: 60000 });
    process.env.DATA_DIR = 'x';
    assert.deepEqual(poolOptions(), { max: 2 });
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
