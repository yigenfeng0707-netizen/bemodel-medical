// MCP 只读端点：API Key 校验（常量时间比较、支持 Bearer 形式）与限流（超限返回 HTTP 429）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mcpHandler, mcpLimiter } from '../src/misc.js';
import { config } from '../src/config.js';

const KEY = 'test-mcp-key-0001';
let server;
let base;
let sent = 0; // 累计请求数：限流器是模块级单例，同进程内的请求共用一个桶

before(async () => {
  // 与 index.js 的挂载顺序一致：限流在前，API Key 校验在后
  const app = express();
  app.use(express.json());
  app.use('/mcp', mcpLimiter, mcpHandler);
  server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => { server.closeAllConnections(); server.close(r); });
});

async function call({ key, via = 'header', method = 'initialize' } = {}) {
  sent++;
  const headers = { 'content-type': 'application/json' };
  if (key && via === 'header') headers['x-api-key'] = key;
  if (key && via === 'bearer') headers.authorization = `Bearer ${key}`;
  const res = await fetch(base + '/mcp/', { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: sent, method }) });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* 非 JSON（限流的文本响应） */ }
  return { status: res.status, body, headers: res.headers };
}

async function withKey(value, fn) {
  const saved = config.mcpApiKey;
  config.mcpApiKey = value;
  try { return await fn(); } finally { config.mcpApiKey = saved; }
}

test('MCP: 正确的 API Key 放行（x-api-key 与 Bearer 两种形式）', async () => {
  await withKey(KEY, async () => {
    for (const via of ['header', 'bearer']) {
      const res = await call({ key: KEY, via });
      assert.equal(res.status, 200);
      assert.equal(res.body.jsonrpc, '2.0');
      assert.equal(res.body.result.serverInfo.name, 'bemodel-mcp');
      assert.equal(res.body.result.protocolVersion, '2025-03-26');
    }
  });
});

test('MCP: 错误或缺失的 Key 返回 HTTP 200 + code 401 信封；未配置 MCP_API_KEY 时拒绝访问', async () => {
  await withKey(KEY, async () => {
    for (const key of ['wrong-key', 'test-mcp-key-000', undefined]) {
      const res = await call({ key });
      assert.equal(res.status, 200);
      assert.equal(res.body.code, 401);
      assert.equal(res.body.data, null);
    }
  });
  await withKey('', async () => {
    const res = await call({ key: KEY });
    assert.equal(res.body.code, 500);
    assert.match(res.body.msg, /MCP_API_KEY/);
  });
});

test('MCP: 未实现的方法返回 JSON-RPC 错误 -32601', async () => {
  await withKey(KEY, async () => {
    const res = await call({ key: KEY, method: 'no/such' });
    assert.equal(res.body.error.code, -32601);
  });
});

test('MCP: 每分钟超过 60 次后返回 429，正确的 Key 也被拦（限流在校验之前）', async () => {
  await withKey(KEY, async () => {
    // 把这个桶打到上限（前面用例已消耗 7 次）
    while (sent < 60) {
      const res = await call({ key: 'wrong-key' });
      assert.equal(res.status, 200, `第 ${sent} 次请求不应被限流`);
    }
    const limited = await call({ key: KEY });
    assert.equal(limited.status, 429);
    assert.match(limited.headers.get('ratelimit-limit'), /^60$/);
    assert.equal(limited.headers.get('ratelimit-remaining'), '0');
    assert.equal(limited.headers.get('x-ratelimit-limit'), null, '不再输出旧版 X-RateLimit-* 头');
    assert.equal(limited.body, null, '限流响应不是 JSON 信封');
  });
});
