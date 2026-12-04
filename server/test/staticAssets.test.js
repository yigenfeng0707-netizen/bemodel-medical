// 前端静态资源托管回归（预压缩协商 / Vary 合并 / 缓存策略 / SPA 回退 / 目录穿越）
//
// 背景：线上实测 .gz 副本被标成 Content-Encoding: gz（非标准编码名，应为 gzip），
// 只支持 gzip 不支持 br 的客户端会解码失败；且 setHeader('Vary') 覆盖了 cors 中间件
// 写入的 Vary: Origin。本套件用与 index.js 相同的装配顺序（cors 在前、静态托管在后）钉死行为。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { mountFrontend, pickPrecompressed } from '../src/static.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bemodel-static-'));
const dist = path.join(tmp, 'dist');
const RAW_JS = 'console.log("bemodel");\n'.repeat(200);
const RAW_HTML = '<!DOCTYPE html><html><body><div id="app"></div></body></html>';
const VARY = (res) => String(res.headers.vary || '').split(',').map((s) => s.trim().toLowerCase());

before(() => {
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'assets', 'app.js'), RAW_JS);
  fs.writeFileSync(path.join(dist, 'assets', 'app.js.br'), zlib.brotliCompressSync(Buffer.from(RAW_JS)));
  fs.writeFileSync(path.join(dist, 'assets', 'app.js.gz'), zlib.gzipSync(Buffer.from(RAW_JS)));
  fs.writeFileSync(path.join(dist, 'index.html'), RAW_HTML);
  fs.writeFileSync(path.join(dist, 'index.html.br'), zlib.brotliCompressSync(Buffer.from(RAW_HTML)));
  fs.writeFileSync(path.join(dist, 'index.html.gz'), zlib.gzipSync(Buffer.from(RAW_HTML)));
  // 非 /assets 的可压缩文件（走短缓存）
  fs.writeFileSync(path.join(dist, 'vendor.json'), '{"name":"bemodel"}');
  fs.writeFileSync(path.join(dist, 'vendor.json.gz'), zlib.gzipSync(Buffer.from('{"name":"bemodel"}')));
  // 目录穿越靶子：与 dist 同级且同前缀的兄弟目录（旧的 startsWith(root) 前缀检查会放行它）
  fs.mkdirSync(path.join(tmp, 'dist-evil'));
  fs.writeFileSync(path.join(tmp, 'dist-evil', 'secret.js.gz'), zlib.gzipSync(Buffer.from('secret')));
  // 文件名里带 `..` 但不是独立路径段的合法文件：守卫不应误拒
  fs.writeFileSync(path.join(dist, 'assets', 'chunk..old.js'), RAW_JS);
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

// 与 index.js 相同的装配顺序：cors 在前（写入 Vary: Origin），静态托管在后
const app = express();
app.use(cors({ origin: ['https://app.example.com'] }));
mountFrontend(app, dist);
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const port = server.address().port;
after(() => { server.close(); });

/** 原样发送请求行（不做 URL 规范化，便于构造 .. 穿越）；返回原始字节而非解码后的正文 */
function request(pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}
// 泄露判定必须看解码后的正文：靶文件是 gzip 压缩的，对原始字节做 includes 查不到明文
const decodeBody = (res) => (res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(res.body) : res.body).toString();

test('br 协商：Content-Encoding br + immutable 长缓存，Vary 同时保留 Origin 与 Accept-Encoding', async () => {
  const res = await request('/assets/app.js', { 'Accept-Encoding': 'gzip, deflate, br' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-encoding'], 'br');
  assert.equal(res.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.deepEqual(VARY(res).sort(), ['accept-encoding', 'origin']);
  assert.equal(zlib.brotliDecompressSync(res.body).toString(), RAW_JS);
});

test('仅 gzip 协商：Content-Encoding 必须是 gzip（回归：曾误标为 gz），正文可被 gunzip 还原', async () => {
  const res = await request('/assets/app.js', { 'Accept-Encoding': 'gzip, deflate' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-encoding'], 'gzip');
  assert.deepEqual(VARY(res).sort(), ['accept-encoding', 'origin']);
  assert.equal(zlib.gunzipSync(res.body).toString(), RAW_JS);
});

test('不支持压缩：回落原文件，无 Content-Encoding，Vary 仍声明 Accept-Encoding', async () => {
  const res = await request('/assets/app.js', { 'Accept-Encoding': 'identity' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-encoding'], undefined);
  assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.ok(VARY(res).includes('accept-encoding'));
  assert.equal(res.body.toString(), RAW_JS);
});

test('br 优先于 gzip：同时支持时返回 brotli 副本', async () => {
  const res = await request('/assets/app.js', { 'Accept-Encoding': 'gzip, br' });
  assert.equal(res.headers['content-encoding'], 'br');
});

test('非 /assets 的可压缩文件：预压缩副本走短缓存（1 小时）', async () => {
  const res = await request('/vendor.json', { 'Accept-Encoding': 'gzip' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-encoding'], 'gzip');
  assert.equal(res.headers['cache-control'], 'public, max-age=3600');
  assert.equal(zlib.gunzipSync(res.body).toString(), '{"name":"bemodel"}');
});

test('SPA 深链回退：返回 index.html 的压缩副本，Cache-Control no-cache', async () => {
  for (const [ae, encoding, decode] of [
    ['gzip', 'gzip', (b) => zlib.gunzipSync(b)],
    ['br', 'br', (b) => zlib.brotliDecompressSync(b)],
  ]) {
    const res = await request('/ontology?concept=X', { 'Accept-Encoding': ae });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(res.headers['content-encoding'], encoding);
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.equal(decode(res.body).toString(), RAW_HTML);
  }
  const plain = await request('/ontology?concept=X', { 'Accept-Encoding': 'identity' });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.body.toString(), RAW_HTML);
});

test('API / MCP 路径不走 SPA 回退', async () => {
  for (const p of ['/api/no-such-endpoint', '/mcp']) {
    const res = await request(p, { 'Accept-Encoding': 'identity' });
    assert.equal(res.status, 404, p);
    assert.ok(!res.body.toString().includes('id="app"'), `${p} 不应返回 index.html`);
  }
});

test('目录穿越：`..` 段路径统一 403，同前缀兄弟目录下的预压缩文件不可达', async () => {
  // 明文、%2e 编码、反斜杠分隔三种写法；不拦的话会掉进 SPA 回退，被当成深链返回 200
  for (const p of [
    '/assets/../../dist-evil/secret.js',
    '/assets/%2e%2e/%2e%2e/dist-evil/secret.js',
    '/assets/..%5c..%5cdist-evil/secret.js',
  ]) {
    const res = await request(p, { 'Accept-Encoding': 'gzip' });
    assert.equal(res.status, 403, p);
    assert.ok(!decodeBody(res).includes('secret'), `${p} 不应泄露 root 之外的文件内容`);
  }
});

test('包含性检查：解析后的路径必须仍在 dist 内（回归：旧的 startsWith(root) 会放行同前缀兄弟目录）', () => {
  assert.equal(pickPrecompressed(dist, '/assets/../../dist-evil/secret.js', 'gzip'), null);
  assert.equal(pickPrecompressed(dist, '/index.html', 'br').file, path.join(dist, 'index.html.br'));
});

test('文件名里含 `..` 但不是独立路径段：不被 `..` 守卫误拒', async () => {
  const res = await request('/assets/chunk..old.js', { 'Accept-Encoding': 'identity' });
  assert.equal(res.status, 200);
  assert.equal(res.body.toString(), RAW_JS);
});
