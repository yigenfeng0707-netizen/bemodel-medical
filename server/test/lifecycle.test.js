// 优雅停机：停止接收新连接 → 等进行中的请求 → 关闭连接池 → 退出；不等 keep-alive 超时；重复信号只处理一次；超时强制退出
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const { createShutdown } = await import('../src/lifecycle.js');

const tick = () => new Promise((r) => setImmediate(r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 起一个真实 http 服务并挂上停机逻辑。
 * keepAliveTimeout 拉到 60s：如果实现退化成「等 keep-alive 连接超时」，测试会在超时断言上失败而不是挂死。
 */
async function start(handler) {
  const exits = [];
  const logs = [];
  const calls = [];
  const server = http.createServer((req, res) => {
    calls.push(req.url);
    handler(req, res);
  });
  server.keepAliveTimeout = 60000;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const shutdown = createShutdown({
    server,
    close: async () => { calls.push('closePools'); },
    exit: (code) => exits.push(code),
    log: (line) => logs.push(line),
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    shutdown, exits, logs, calls, server,
    dispose: () => { server.closeAllConnections(); },
  };
}

// 模拟网关：通过同一个 keep-alive 代理复用连接
function gateway(maxSockets = 1) {
  const agent = new http.Agent({ keepAlive: true, maxSockets });
  const get = (url) => new Promise((resolve, reject) => {
    http.get(url, { agent }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    }).on('error', reject);
  });
  return { get, close: () => agent.destroy() };
}

const delay = (ms) => (req, res) => setTimeout(() => res.end('ok'), ms);

test('createShutdown: 进行中的请求正常完成，随后关闭连接池并以 0 退出（不等 keep-alive 超时）', async () => {
  const h = await start(delay(80));
  const gw = gateway();
  try {
    await gw.get(h.url + '/warm'); // 让代理持有 keep-alive 连接
    const pending = gw.get(h.url + '/slow');
    await sleep(20);
    h.shutdown('SIGTERM');
    const res = await pending;
    assert.equal(res.status, 200, '停机时进行中的请求应正常完成');
    assert.equal(res.body, 'ok');
    const deadline = Date.now() + 3000;
    while (h.exits.length === 0 && Date.now() < deadline) await sleep(10);
    assert.deepEqual(h.exits, [0], '请求结束后应立即退出，而不是等 60s 的 keep-alive 超时');
    assert.deepEqual(h.calls, ['/warm', '/slow', 'closePools']);
    assert.ok(h.logs.some((l) => l.includes('SIGTERM') && l.includes('最多 20 秒')));
  } finally { gw.close(); h.dispose(); }
});

test('createShutdown: 停机期间在旧 keep-alive 连接上新到的请求照常处理，但响应带 Connection: close', async () => {
  // 按查询参数延迟：/slow?ms=200 让连接 A 先空出来，连接 B 上的请求还在进行中
  const h = await start((req, res) => setTimeout(() => res.end(req.url.includes('late') ? 'late' : 'ok'), Number(new URL(req.url, 'http://x').searchParams.get('ms') || 0)));
  const gw = gateway(2);
  try {
    const a = gw.get(h.url + '/slow?ms=200');
    const b = gw.get(h.url + '/slow?ms=400');
    await sleep(30);
    h.shutdown('SIGTERM');
    assert.equal((await a).status, 200);
    // a 的连接仍是 keep-alive，代理会复用它发送新请求
    const late = await gw.get(h.url + '/late');
    assert.equal(late.status, 200, '停机期间新到的请求应照常处理');
    assert.equal(late.headers.connection, 'close', '响应应指示对端不再复用连接');
    assert.equal((await b).status, 200);
    assert.equal(h.shutdown('SIGTERM'), false, '重复信号不再处理');
    await sleep(30);
    assert.deepEqual(h.exits, [0]);
    assert.deepEqual(h.calls, ['/slow?ms=200', '/slow?ms=400', '/late', 'closePools']);
  } finally { gw.close(); h.dispose(); }
});

test('createShutdown: 没有进行中的请求时立即退出', async () => {
  const h = await start(delay(1));
  const gw = gateway();
  try {
    await gw.get(h.url + '/warm');
    h.shutdown('SIGINT');
    await tick();
    await sleep(20);
    assert.deepEqual(h.exits, [0]);
    assert.deepEqual(h.calls, ['/warm', 'closePools']);
  } finally { gw.close(); h.dispose(); }
});

test('createShutdown: 关闭连接池出错仍然退出，并留下日志', async () => {
  const server = http.createServer((req, res) => res.end('ok'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const exits = [];
  const logs = [];
  createShutdown({
    server,
    close: async () => { throw new Error('connection terminated'); },
    exit: (code) => exits.push(code),
    log: (line) => logs.push(line),
  })('SIGTERM');
  await tick();
  assert.deepEqual(exits, [0]);
  assert.ok(logs.some((l) => l.includes('connection terminated')), logs.join('\n'));
});

test('createShutdown: 进行中的请求超时未结束则断开连接并以 1 强制退出', async () => {
  const h = await start(() => {}); // 请求一直不响应
  const gw = gateway();
  try {
    // 缩短等待上限后重新挂一份停机逻辑（start 里那份不用）
    const exits = [];
    const shutdown = createShutdown({ server: h.server, close: async () => {}, timeoutMs: 80, exit: (c) => exits.push(c), log: () => {} });
    const pending = gw.get(h.url + '/hang').catch((e) => `aborted:${e.code}`);
    await sleep(20);
    shutdown('SIGTERM');
    assert.match(await pending, /^aborted:/);
    await sleep(60);
    assert.deepEqual(exits, [1]);
  } finally { gw.close(); h.dispose(); }
});
