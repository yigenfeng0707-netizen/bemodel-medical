// R3 可观测性与限流：结构化日志（JSON 行 + 脱敏）、请求 ID 中间件、统一错误处理、
// trust proxy 网段信任（线上实测结论）、全局限流
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { logger, redactFields, requestLogger, errorHandler, requestFields, errorFields } from '../src/logger.js';
import { parseTrustProxy } from '../src/config.js';

// ---------- 结构化日志 ----------

test('logger: 每行一个 JSON 对象，含 t/lvl/msg 字段', () => {
  const lines = [];
  const orig = console.log;
  console.log = (l) => lines.push(l);
  try { logger.info('hello', { a: 1 }); } finally { console.log = orig; }
  assert.equal(lines.length, 1);
  const obj = JSON.parse(lines[0]);
  assert.equal(obj.lvl, 'info');
  assert.equal(obj.msg, 'hello');
  assert.equal(obj.a, 1);
  assert.ok(!Number.isNaN(Date.parse(obj.t)));
});

test('logger: error 级别走 stderr，且日志不会因字段名含敏感词而泄露值', () => {
  const out = [];
  const orig = console.error;
  console.error = (l) => out.push(l);
  try {
    logger.error('auth failed', { password: 'p@ss', access_token: 'jwt-value', apiKey: 'ak', nested: { secret: 's', plain: 'ok' } });
  } finally { console.error = orig; }
  assert.equal(out.length, 1);
  const obj = JSON.parse(out[0]);
  assert.equal(obj.password, '[redacted]');
  assert.equal(obj.access_token, '[redacted]');
  assert.equal(obj.apiKey, '[redacted]');
  assert.equal(obj.nested.secret, '[redacted]');
  assert.equal(obj.nested.plain, 'ok');
});

test('redactFields: 非敏感字段原样保留，数组不递归', () => {
  const out = redactFields({ ip: '1.2.3.4', tags: ['a'], token_id: 'x' });
  assert.equal(out.ip, '1.2.3.4');
  assert.deepEqual(out.tags, ['a']);
  assert.equal(out.token_id, '[redacted]');
});

test('requestFields/errorFields: 请求摘要与错误摘要形状稳定', () => {
  const rf = requestFields({ id: 'abc', method: 'GET', path: '/x', ip: '1.1.1.1' }, { status: 200, duration_ms: 3 });
  assert.deepEqual(rf, { id: 'abc', method: 'GET', path: '/x', status: 200, duration_ms: 3, ip: '1.1.1.1' });
  const ef = errorFields(new Error('boom'));
  assert.equal(ef.name, 'Error');
  assert.equal(ef.message, 'boom');
  assert.ok(ef.stack.includes('boom') || typeof ef.stack === 'string');
});

// ---------- 请求 ID / 错误处理（真实 HTTP） ----------

async function serve(app) {
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

test('requestLogger: 分配 16 位十六进制 ID 并在响应头回带；请求日志带 req 摘要', async () => {
  const lines = [];
  const orig = console.log;
  console.log = (l) => lines.push(l);
  const app = express();
  app.use(requestLogger());
  app.get('/ping', (req, res) => res.json({ ok: true }));
  const { base, close } = await serve(app);
  try {
    const res = await fetch(base + '/ping?q=1');
    assert.equal(res.status, 200);
    const id = res.headers.get('x-request-id');
    assert.match(id, /^[0-9a-f]{16}$/);
    // finish 事件在响应完成后触发，日志行异步落盘——轮询等待
    for (let i = 0; i < 50 && !lines.length; i++) await new Promise((r) => setTimeout(r, 20));
    const reqLine = lines.map((l) => JSON.parse(l)).find((o) => o.msg === 'request');
    assert.ok(reqLine, '应输出 request 日志');
    assert.equal(reqLine.req.id, id);
    assert.equal(reqLine.req.method, 'GET');
    assert.equal(reqLine.req.path, '/ping');
    assert.equal(reqLine.req.status, 200);
    assert.ok(Number.isFinite(reqLine.req.duration_ms));
  } finally {
    console.log = orig;
    await close();
  }
});

test('errorHandler: 非业务异常返回 HTTP 200 + code 500 信封（前端依赖该形态），并记结构化错误日志', async () => {
  const errs = [];
  const orig = console.error;
  console.error = (l) => errs.push(l);
  const app = express();
  app.use(requestLogger());
  app.get('/boom', () => { throw new Error('数据库炸了'); });
  app.use(errorHandler());
  const { base, close } = await serve(app);
  try {
    const res = await fetch(base + '/boom');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.code, 500);
    assert.match(body.msg, /数据库炸了/);
    assert.ok(res.headers.get('x-request-id'), '错误响应同样回带请求 ID');
    for (let i = 0; i < 50 && !errs.length; i++) await new Promise((r) => setTimeout(r, 20));
    const logged = JSON.parse(errs[0]);
    assert.equal(logged.lvl, 'error');
    assert.equal(logged.err.name, 'Error');
    assert.ok(logged.req.id, '错误日志带请求 ID');
  } finally {
    console.error = orig;
    await close();
  }
});

test('errorHandler: 业务异常（BizException）不记错误日志，消息原样透出', async () => {
  const errs = [];
  const orig = console.error;
  console.error = (l) => errs.push(l);
  class BizException extends Error { constructor(m) { super(m); this.name = 'BizException'; } }
  const app = express();
  app.use(requestLogger());
  app.get('/biz', () => { throw new BizException('参数不合法'); });
  app.use(errorHandler());
  const { base, close } = await serve(app);
  try {
    const res = await fetch(base + '/biz');
    const body = await res.json();
    assert.equal(body.code, 500);
    assert.equal(body.msg, '参数不合法');
    for (let i = 0; i < 50 && errs.length < 1; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(errs.length, 0, '业务异常不产生 error 日志');
  } finally {
    console.error = orig;
    await close();
  }
});

// ---------- trust proxy（R3-2，按线上实测的网段信任） ----------

test('parseTrustProxy: 默认为实测网段列表；false/0 关闭；正整数按跳数；列表按逗号拆', () => {
  assert.deepEqual(parseTrustProxy(undefined), ['loopback', 'linklocal', 'uniquelocal', '100.64.0.0/10', '21.0.0.1']);
  assert.deepEqual(parseTrustProxy(''), ['loopback', 'linklocal', 'uniquelocal', '100.64.0.0/10', '21.0.0.1']);
  assert.equal(parseTrustProxy('false'), false);
  assert.equal(parseTrustProxy('0'), false);
  assert.equal(parseTrustProxy('3'), 3);
  assert.deepEqual(parseTrustProxy('10.0.0.0/8, 21.0.0.1'), ['10.0.0.0/8', '21.0.0.1']);
  assert.throws(() => parseTrustProxy('true'), /拒绝启动/);
});

test('trust proxy 网段信任：XFF「客户端, 内网跳, CGNAT 跳」解析出真实客户端；伪造头在网关覆盖前提下不可注入', async () => {
  const app = express();
  app.set('trust proxy', parseTrustProxy(undefined));
  app.get('/who', (req, res) => res.json({ ip: req.ip, ips: req.ips }));
  const { base, close } = await serve(app);
  try {
    // 模拟线上链路：网关已整体覆盖 XFF（客户端在首位，其后是内网跳）
    const res = await fetch(base + '/who', { headers: { 'x-forwarded-for': '123.57.117.163, 172.18.13.167, 100.116.90.188' } });
    const body = await res.json();
    assert.equal(body.ip, '123.57.117.163', 'req.ip 应为真实客户端而非网关 21.0.0.1');
    assert.deepEqual(body.ips, ['123.57.117.163', '172.18.13.167', '100.116.90.188'], 'req.ips 为 XFF 全链（客户端在首）');
    // 无 XFF（如内网直连）：req.ip 为 socket 对端
    const direct = await fetch(base + '/who');
    assert.equal((await direct.json()).ip, '127.0.0.1');
  } finally { await close(); }
});

// ---------- 全局限流（R3-2） ----------

test('全局限流：同一 IP 超过阈值返回 429 + 文本消息，响应头为标准 RateLimit', async () => {
  const app = express();
  app.set('trust proxy', parseTrustProxy(undefined));
  app.use(rateLimit({ windowMs: 60 * 1000, max: 3, standardHeaders: true, legacyHeaders: false, message: '请求过于频繁，请稍后再试' }));
  app.get('/x', (req, res) => res.json({ ok: true }));
  const { base, close } = await serve(app);
  try {
    for (let i = 0; i < 3; i++) {
      const res = await fetch(base + '/x');
      assert.equal(res.status, 200, `第 ${i + 1} 次不应被限流`);
    }
    const limited = await fetch(base + '/x');
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('ratelimit-limit'), '3');
    assert.equal(limited.headers.get('ratelimit-remaining'), '0');
    assert.match(await limited.text(), /请求过于频繁/);
  } finally { await close(); }
});

after(async () => { /* 限流桶随进程退出，无需清理 */ });
