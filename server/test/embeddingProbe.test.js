// 向量端点就绪探测回归（生产契约）
//
// 背景：容器内置的本地向量服务 embed/server.mjs（bge-small-zh-v1.5 ONNX）只实现
//   POST /v1/embeddings 与 GET /health，并没有 GET /v1/models。
// 若探活打在 /models 上，生产环境会把「可用端点」误判为不可达，向量补齐永不执行，
// 知识检索静默降级为关键词路 —— 而本地 Ollama（有 /v1/models）反而能通过，缺陷会漏到上线。
//
// 本测试用一个「只实现 /v1/embeddings」的假服务复刻生产接口契约，把该行为钉死。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

// 探活实现直接读 config.embedding，测试用独立进程环境覆盖
process.env.EMBEDDING_BASE_URL = '';
process.env.EMBEDDING_TIMEOUT_MS = '2000';

const { embeddingEndpointReachable } = await import('../src/knowledge.js');
const { config } = await import('../src/config.js');

/** 起一个假向量服务：只实现生产同款路由（POST /v1/embeddings + GET /health），无 /models */
function startFakeEmbed({ withModels = false, failEmbedding = false } = {}) {
  const server = http.createServer((req, res) => {
    const json = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'GET' && req.url === '/health') return json(200, { status: 'ok' });
    if (withModels && req.method === 'GET' && req.url === '/v1/models') {
      return json(200, { object: 'list', data: [{ id: 'bge-small-zh-v1.5' }] });
    }
    if (req.method !== 'POST' || !req.url.startsWith('/v1/embeddings')) return json(404, { error: { message: 'not found' } });
    if (failEmbedding) return json(500, { error: { message: 'boom' } });
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const { input } = JSON.parse(raw || '{}');
      const texts = Array.isArray(input) ? input : [input];
      return json(200, {
        object: 'list',
        data: texts.map((_, index) => ({ object: 'embedding', index, embedding: [0.1, 0.2, 0.3] })),
        model: 'bge-small-zh-v1.5',
      });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}/v1` });
    });
  });
}

test('探活命中生产同款端点（仅 /v1/embeddings，无 /models）→ 判定为可用', async () => {
  const { server, baseUrl } = await startFakeEmbed();
  const old = config.embedding.baseUrl;
  config.embedding.baseUrl = baseUrl;
  try {
    assert.equal(await embeddingEndpointReachable(), true);
  } finally {
    config.embedding.baseUrl = old;
    server.close();
  }
});

test('探活命中 OpenAI 兼容服务（/models + /embeddings 都有）→ 判定为可用', async () => {
  const { server, baseUrl } = await startFakeEmbed({ withModels: true });
  const old = config.embedding.baseUrl;
  config.embedding.baseUrl = baseUrl;
  try {
    assert.equal(await embeddingEndpointReachable(), true);
  } finally {
    config.embedding.baseUrl = old;
    server.close();
  }
});

test('端点在监听但 embeddings 报错 → 判定为不可用（不做补齐，诚实降级）', async () => {
  const { server, baseUrl } = await startFakeEmbed({ failEmbedding: true });
  const old = config.embedding.baseUrl;
  config.embedding.baseUrl = baseUrl;
  try {
    assert.equal(await embeddingEndpointReachable(), false);
  } finally {
    config.embedding.baseUrl = old;
    server.close();
  }
});

test('端点未监听 → 快速失败（不得拖住服务启动）', async () => {
  // 取一个确定没人监听的端口
  const probe = http.createServer();
  const port = await new Promise((r) => probe.listen(0, '127.0.0.1', () => r(probe.address().port)));
  await new Promise((r) => probe.close(r));
  const old = config.embedding.baseUrl;
  config.embedding.baseUrl = `http://127.0.0.1:${port}/v1`;
  const t0 = Date.now();
  try {
    assert.equal(await embeddingEndpointReachable(3000), false);
  } finally {
    config.embedding.baseUrl = old;
  }
  assert.ok(Date.now() - t0 < 3000, '不可达时应快速失败，而不是等满超时');
});

test('baseUrl 为空 → 直接判定不可用，不发起任何请求', async () => {
  const old = config.embedding.baseUrl;
  config.embedding.baseUrl = '';
  try {
    assert.equal(await embeddingEndpointReachable(), false);
  } finally {
    config.embedding.baseUrl = old;
  }
});
