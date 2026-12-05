// 线上复验 · 响应头层 + API 层（须用 node:https 原样发请求：fetch 会自动解压并抹掉 Content-Encoding）
// 用法（仓库根目录）：BEMODEL_DEMO_PASSWORD=<只读演示账号口令> node scripts/verify/live-verify.mjs [期望的build commit]
//   可选环境变量：MS_SHOW_HOST（默认当前线上实例）。
//   前置：本地 web/dist 须与线上同一构建（先 cd web && npm run build），静态资源比对以它为准；
//         未设置 BEMODEL_DEMO_PASSWORD 时登录与业务列表两项记为失败，其余检查照常。
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HOST = process.env.MS_SHOW_HOST || 'gsym236998-bemodel-medical.ms.show';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist/assets');
const WANT_BUILD = process.argv[2] || '';
const results = [];
// info=true 的检查只记录现状、不计入失败（例如网关对 HEAD 的行为不是本次改动）
const record = (name, pass, detail, info = false) => {
  results.push({ name, pass, info });
  console.log(`${info ? 'INFO' : pass ? 'PASS' : 'FAIL'} | ${name} | ${detail}`);
};

function request(pathname, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const h = { 'User-Agent': UA, ...headers };
    if (body) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(body); }
    const req = https.request({ host: HOST, path: pathname, method, headers: h, timeout: 30000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const vary = (res) => String(res.headers.vary || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const CE = { br: (b) => zlib.brotliDecompressSync(b), gzip: (b) => zlib.gunzipSync(b) };
const localText = (name) => fs.readFileSync(path.join(DIST, path.basename(name)));

// ---------- 响应头层 ----------
const home = await request('/', { headers: { 'Accept-Encoding': 'identity' } });
const entry = home.body.toString().match(/assets\/index-[A-Za-z0-9_-]+\.js/)?.[0];
const csp = String(home.headers['content-security-policy'] || '');
record('首页', home.status === 200 && /id="app"/.test(home.body.toString()), `HTTP ${home.status}，入口 ${entry ?? '-'}`);
record('首页嵌入指令（iframe 托管）',
  !home.headers['x-frame-options'] && /frame-ancestors[^;]*modelscope\.cn/.test(csp),
  `x-frame-options=${home.headers['x-frame-options'] ?? '无'}；frame-ancestors=${csp.match(/frame-ancestors[^;]*/)?.[0] ?? '缺失'}`);
record('首页 Cache-Control', home.headers['cache-control'] === 'no-cache', String(home.headers['cache-control']));

if (entry) {
  const raw = localText(entry);
  for (const [label, ae, want] of [['br+gzip', 'gzip, deflate, br', 'br'], ['仅 gzip', 'gzip, deflate', 'gzip']]) {
    const r = await request('/' + entry, { headers: { 'Accept-Encoding': ae } });
    let decoded = null;
    try { decoded = CE[r.headers['content-encoding']]?.(r.body); } catch { /* 解码失败 */ }
    record(`主 JS 协商 ${label}`, r.status === 200 && r.headers['content-encoding'] === want
      && vary(r).includes('origin') && vary(r).includes('accept-encoding') && decoded?.equals(raw),
    `CE=${r.headers['content-encoding'] ?? '-'}（期望 ${want}） Vary=${r.headers.vary ?? '-'} CC=${r.headers['cache-control'] ?? '-'} 传输 ${r.body.length} 字节，解码${decoded?.equals(raw) ? '后与本地构建一致' : '失败或不一致'}`);
  }
  const id = await request('/' + entry, { headers: { 'Accept-Encoding': 'identity' } });
  record('主 JS 不压缩', id.status === 200 && !id.headers['content-encoding'] && id.body.equals(raw)
    && vary(id).includes('accept-encoding'),
  `CE=${id.headers['content-encoding'] ?? '-'} Vary=${id.headers.vary ?? '-'} ${id.body.length} 字节`);

  // 懒加载分块与主 CSS：分块取本地构建里非入口的任一 JS（hash 每次构建都变，不能写死），
  // 主 CSS 以首页实际引用的为准（其余 css 是路由分块，不少小于预压缩阈值、本就没有 .gz 副本）
  const entryFile = path.basename(entry);
  const lazyChunk = fs.readdirSync(DIST).find((f) => f.endsWith('.js') && f !== entryFile);
  const mainCss = home.body.toString().match(/assets\/index-[A-Za-z0-9_-]+\.css/)?.[0];
  for (const [name, asset] of [['懒加载分块', lazyChunk], ['主 CSS', mainCss]]) {
    if (!asset) { record(`仅 gzip：${name}`, false, '本地构建或首页里找不到样本'); continue; }
    const file = path.basename(asset);
    const r = await request('/assets/' + file, { headers: { 'Accept-Encoding': 'gzip, deflate' } });
    const rawA = localText(file);
    let same = false;
    try { same = zlib.gunzipSync(r.body).equals(rawA); } catch { /* 非 gzip */ }
    record(`仅 gzip：${name}`, r.status === 200 && r.headers['content-encoding'] === 'gzip' && same,
      `${file} CE=${r.headers['content-encoding'] ?? '-'} age=${r.headers.age ?? '-'} 传输 ${r.body.length} 字节，解码${same ? '后与本地构建一致' : '失败或不一致'}`);
  }
  const head = await request('/' + entry, { method: 'HEAD', headers: { 'Accept-Encoding': 'gzip' } });
  record('HEAD 请求（网关行为，非应用行为）', true, `HTTP ${head.status} x-fc-error-type=${head.headers['x-fc-error-type'] ?? '-'}（应用自身对 HEAD 返回 200，见容器实测）`, true);
}

const deep = await request('/ontology?concept=X', { headers: { 'Accept-Encoding': 'gzip, deflate, br' } });
record('SPA 深链回退', deep.status === 200 && /text\/html/.test(deep.headers['content-type'] || '')
  && deep.headers['cache-control'] === 'no-cache' && /id="app"/.test(deep.body.toString()),
  `HTTP ${deep.status} CE=${deep.headers['content-encoding'] ?? '-'} CC=${deep.headers['cache-control'] ?? '-'}`);

// 线上对 `..` 路径有两层：魔搭网关先处理明文 / %2e 编码写法（越界直接 400），带反斜杠的写法到达应用由守卫 403。
// 判定标准是「被拒绝且不泄露」；响应带 Vary 说明是应用答的，否则是网关。
for (const p of ['/assets/../../etc/passwd', '/assets/%2e%2e/%2e%2e/etc/passwd', '/assets/..%5c..%5cetc/passwd']) {
  const r = await request(p, { headers: { 'Accept-Encoding': 'gzip, deflate' } });
  const text = r.body.toString();
  record(`.. 段路径 ${p}`, [400, 403].includes(r.status) && !/root:|id="app"/.test(text),
    `HTTP ${r.status}（${r.headers.vary ? '应用' : '网关'}）${text ? '，正文 ' + text.replace(/\s+/g, ' ').slice(0, 40) : ''}`);
}
{
  const r = await request('/ontology/../api/health', { headers: { 'Accept-Encoding': 'gzip' } });
  record('网关对 `..` 的规范化（环境行为，非应用行为）', true,
    `GET /ontology/../api/health → HTTP ${r.status} CT=${(r.headers['content-type'] || '-').split(';')[0]}：${/json/.test(r.headers['content-type'] || '') ? '网关已规范化为 /api/health' : r.body.toString().replace(/\s+/g, ' ').slice(0, 40)}`, true);
}
const api404 = await request('/api/no-such-endpoint', { headers: { 'Accept-Encoding': 'gzip' } });
record('/api/* 不走 SPA 回退', !/id="app"/.test(api404.body.toString()), `HTTP ${api404.status} CT=${api404.headers['content-type']}`);

// ---------- API 层 ----------
const health = await request('/api/health', { headers: { 'Accept-Encoding': 'gzip' } });
let hj = null;
try { hj = JSON.parse(health.body.toString()); } catch { /* 非 JSON */ }
// 传入期望的 commit（第一个命令行参数，完整或短 SHA 均可）时，同时核对 build：证明在线的是本次 commit 的实例
const buildMatches = (build) => !!WANT_BUILD && (build === WANT_BUILD || (WANT_BUILD.length < 40 && String(build || '').startsWith(WANT_BUILD)));
record('GET /api/health', hj?.code === 0 && hj?.data?.status === 'up' && (!WANT_BUILD || buildMatches(hj?.data?.build)),
  `HTTP ${health.status} build=${hj?.data?.build ?? '-'}${WANT_BUILD ? `（期望 ${WANT_BUILD.slice(0, 7)}）` : ''} body=${health.body.toString().slice(0, 150)}`);
const ready = await request('/api/ready', { headers: { 'Accept-Encoding': 'gzip' } });
let rj = null;
try { rj = JSON.parse(ready.body.toString()); } catch { /* 非 JSON */ }
record('GET /api/ready', ready.status === 200 && rj?.code === 0 && rj?.data?.db === 'up',
  `HTTP ${ready.status} db=${rj?.data?.db ?? '-'} build=${rj?.data?.build ?? '-'}`);

// 只读演示账号（VIEWER）做一次登录冒烟；口令从环境变量读取，不打印
const pwd = process.env.BEMODEL_DEMO_PASSWORD;
if (!pwd) {
  record('登录冒烟', false, '未设置 BEMODEL_DEMO_PASSWORD（只读演示账号口令），登录与业务列表未验证');
} else {
  const login = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'demo', password: pwd }) });
  let lj = null;
  try { lj = JSON.parse(login.body.toString()); } catch { /* 非 JSON */ }
  record('POST /api/auth/login（demo）', lj?.code === 0 && !!lj?.data?.token, `HTTP ${login.status} code=${lj?.code} role=${lj?.data?.role ?? '-'} token 长度=${lj?.data?.token?.length ?? 0}`);
  if (lj?.data?.token) {
    const list = await request('/api/domain/list', { headers: { 'X-Token': lj.data.token, 'Accept-Encoding': 'gzip' } });
    let dj = null;
    try { dj = JSON.parse(list.body.toString()); } catch { /* 非 JSON */ }
    const data = Array.isArray(dj?.data) ? dj.data : dj?.data?.list ?? dj?.data?.rows ?? [];
    record('GET /api/domain/list（带 X-Token）', dj?.code === 0 && (Array.isArray(data) ? data.length : 0) > 0,
      `HTTP ${list.status} code=${dj?.code} count=${Array.isArray(data) ? data.length : JSON.stringify(dj?.data ?? null).slice(0, 80)}`);
  }
}

const failed = results.filter((r) => !r.pass && !r.info);
console.log(`\n汇总：${results.filter((r) => !r.info).length - failed.length} 项通过，${failed.length} 项失败，${results.filter((r) => r.info).length} 项仅记录`);
process.exit(failed.length ? 1 : 0);
