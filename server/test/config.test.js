// CORS 白名单生产兜底测试：通配符强制清空，非生产保留
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeCorsOrigins } from '../src/config.js';

test('sanitizeCorsOrigins: 生产含 * 强制清空', () => {
  assert.deepEqual(sanitizeCorsOrigins(['*'], true), []);
});

test('sanitizeCorsOrigins: 生产具体域名保留', () => {
  assert.deepEqual(sanitizeCorsOrigins(['https://a.example.com', 'https://b.cn'], true), ['https://a.example.com', 'https://b.cn']);
});

test('sanitizeCorsOrigins: 非生产含 * 原样保留（本地开发跨域调试）', () => {
  assert.deepEqual(sanitizeCorsOrigins(['*'], false), ['*']);
});

test('sanitizeCorsOrigins: 空列表透传', () => {
  assert.deepEqual(sanitizeCorsOrigins([], true), []);
});