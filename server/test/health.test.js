// 健康检查响应体与探针路由：/health 存活（build 是部署工作流判定「本次 commit 的实例已在线」的依据）、
// /ready 就绪（平台库不可达时 503）、/diag/xff 转发链诊断（令牌保护）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { healthPayload, readyPayload, readinessProbe, diagXffPayload, probeRouter } from '../src/health.js';
import { config } from '../src/config.js';

// 把路由挂到临时端口上用真实 HTTP 请求验证：探针的关键在状态码，不只是信封
async function serve(router) {
  const app = express();
  app.use('/api', router);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (path, headers = {}) => {
    const res = await fetch(base + path, { headers });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* 非 JSON（如默认 404 页） */ }
    return { status: res.status, body };
  };
  return { get, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

test('healthPayload: 携带构建标识 build 与 LLM 配置状态', () => {
  const body = healthPayload({ buildSha: '6d83e2207f', llmConfigured: true });
  assert.equal(body.code, 0);
  assert.equal(body.data.status, 'up');
  assert.equal(body.data.llm, 'configured');
  assert.equal(body.data.build, '6d83e2207f');
  assert.ok(Number.isFinite(Date.parse(body.data.time)));
});

test('healthPayload: 未注入构建标识时 build 为空串且字段仍在；LLM 未配置为 degraded', () => {
  const body = healthPayload({ buildSha: '', llmConfigured: false });
  assert.equal(body.data.llm, 'degraded');
  assert.ok(Object.hasOwn(body.data, 'build'));
  assert.equal(body.data.build, '');
});

test('healthPayload: 默认取 config.buildSha（进程启动时从 BUILD_SHA 读入）', () => {
  assert.equal(healthPayload().data.build, config.buildSha);
});

test('readyPayload: db 为 up/down，并带构建标识', () => {
  assert.deepEqual(readyPayload({ dbUp: true, buildSha: 'abc1234' }), { code: 0, msg: 'ok', data: { db: 'up', build: 'abc1234' } });
  assert.deepEqual(readyPayload({ dbUp: false, buildSha: 'abc1234' }).data, { db: 'down', build: 'abc1234' });
});

test('readinessProbe: 查询成功为 true；出错、未提供查询、超时都为 false 且不抛出', async () => {
  assert.equal(await readinessProbe({ query: async () => ({ rows: [{}] }) }), true);
  assert.equal(await readinessProbe({ query: async () => { throw new Error('connection refused'); } }), false);
  assert.equal(await readinessProbe({ query: () => Promise.reject(new Error('boom')) }), false);
  assert.equal(await readinessProbe({}), false);
  assert.equal(await readinessProbe({ query: 'not a function' }), false);
  // 一直不返回的查询：到预算时间按未就绪处理
  const t0 = Date.now();
  assert.equal(await readinessProbe({ query: () => new Promise(() => {}), timeoutMs: 50 }), false);
  assert.ok(Date.now() - t0 < 1000, '不应被卡住的查询拖住');
});

test('diagXffPayload: 原样带出转发头、连接来源地址与 trust proxy 设置；缺失为 null', () => {
  const body = diagXffPayload({ remoteAddress: '10.0.0.7', headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.1', 'x-real-ip': '1.2.3.4' }, trustProxy: false, ip: '10.0.0.7', ips: [] });
  assert.deepEqual(body.data, { remoteAddress: '10.0.0.7', xForwardedFor: '1.2.3.4, 10.0.0.1', xRealIp: '1.2.3.4', trustProxy: false, ip: '10.0.0.7', ips: [] });
  assert.deepEqual(diagXffPayload().data, { remoteAddress: null, xForwardedFor: null, xRealIp: null, trustProxy: null, ip: null, ips: [] });
});

test('probeRouter: /health 返回 200 与 LLM 状态；/ready 数据库正常 200、不可达 503', async () => {
  let dbUp = true;
  const h = await serve(probeRouter({
    llmConfigured: () => true,
    dbProbe: async () => { if (!dbUp) throw new Error('down'); },
  }));
  try {
    const health = await h.get('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.code, 0);
    assert.equal(health.body.data.llm, 'configured');

    const okReady = await h.get('/api/ready');
    assert.equal(okReady.status, 200);
    assert.equal(okReady.body.data.db, 'up');
    assert.equal(okReady.body.data.build, config.buildSha);

    dbUp = false;
    const bad = await h.get('/api/ready');
    assert.equal(bad.status, 503, '数据库不可达必须体现在状态码上');
    assert.equal(bad.body.code, 0);
    assert.equal(bad.body.data.db, 'down');
  } finally { await h.close(); }
});

test('probeRouter: /ready 默认 2 秒预算，卡住的查询按未就绪处理', async () => {
  const h = await serve(probeRouter({ dbProbe: () => new Promise(() => {}) }));
  try {
    const t0 = Date.now();
    const res = await h.get('/api/ready');
    assert.equal(res.status, 503);
    assert.ok(Date.now() - t0 >= 1900 && Date.now() - t0 < 4000, `应在 2s 预算左右返回，实际 ${Date.now() - t0}ms`);
  } finally { await h.close(); }
});

test('probeRouter: 未配置 DIAG_TOKEN 时 /diag/xff 与不存在的地址行为一致（404）', async () => {
  const h = await serve(probeRouter({ diagToken: '' }));
  try {
    const diag = await h.get('/api/diag/xff', { 'x-diag-token': 'anything' });
    const missing = await h.get('/api/no-such-path');
    assert.equal(diag.status, 404);
    assert.equal(missing.status, 404);
    assert.deepEqual(diag.body, missing.body, '响应体也不应暴露端点存在');
  } finally { await h.close(); }
});

test('probeRouter: /diag/xff 缺少或错误的令牌返回 403，正确令牌返回转发链信息', async () => {
  const h = await serve(probeRouter({ diagToken: 's3cret-token', trustProxy: () => false }));
  try {
    assert.equal((await h.get('/api/diag/xff')).status, 403);
    assert.equal((await h.get('/api/diag/xff', { 'x-diag-token': 'wrong' })).status, 403);
    assert.equal((await h.get('/api/diag/xff', { 'x-diag-token': 's3cret-token-extra' })).status, 403);

    const res = await h.get('/api/diag/xff', { 'x-diag-token': 's3cret-token', 'x-forwarded-for': '198.51.100.7' });
    assert.equal(res.status, 200);
    assert.equal(res.body.code, 0);
    assert.equal(res.body.data.xForwardedFor, '198.51.100.7');
    assert.equal(res.body.data.trustProxy, false);
    // 未设 trust proxy 时，Express 把直连的对端当作客户端地址
    assert.equal(res.body.data.ip, res.body.data.remoteAddress);
    assert.ok(['127.0.0.1', '::ffff:127.0.0.1'].includes(res.body.data.ip));
  } finally { await h.close(); }
});
