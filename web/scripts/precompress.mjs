/**
 * 构建后预压缩：为静态产物生成 .br / .gz 副本
 *
 * 生产部署形态是「后端同端口托管前端静态资源」，没有 nginx 之类的反向代理做压缩，
 * 因此必须在构建期产出预压缩文件，由服务端按 Accept-Encoding 择一返回。
 * 预压缩比运行时压缩更稳：不改写 res.write/end 流，不动 Content-Length 语义。
 *
 * 用法：npm run build（已串在 vite build 之后）
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

const DIST = path.resolve(process.argv[2] || 'dist');
/** 只压文本类；阈值 1KB 以下压了反而变大 */
const EXTENSIONS = new Set(['.js', '.css', '.html', '.svg', '.json', '.map', '.txt', '.xml', '.woff', '.woff2']);
const MIN_SIZE = 1024;

if (!fs.existsSync(DIST)) {
  console.error(`[precompress] 找不到产物目录：${DIST}（先执行 vite build）`);
  process.exit(1);
}

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

const files = walk(DIST).filter((f) => EXTENSIONS.has(path.extname(f).toLowerCase()));
let brCount = 0;
let gzCount = 0;
let rawTotal = 0;
let brTotal = 0;

for (const file of files) {
  const stat = fs.statSync(file);
  if (stat.size < MIN_SIZE) continue;
  const buf = await fs.promises.readFile(file);
  rawTotal += buf.length;
  // br 质量 11 体积最小；gz 质量 9 作为不支持 br 的兜底
  const brBuf = await brotli(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } });
  const gzBuf = await gzip(buf, { level: 9 });
  await fs.promises.writeFile(file + '.br', brBuf);
  await fs.promises.writeFile(file + '.gz', gzBuf);
  brCount++;
  gzCount++;
  brTotal += brBuf.length;
}

if (brCount === 0) {
  console.log('[precompress] 无可压缩文件，跳过');
} else {
  const kb = (n) => (n / 1024).toFixed(1) + 'KB';
  console.log(`[precompress] ${brCount} 个文件已预压缩：原始 ${kb(rawTotal)} → brotli ${kb(brTotal)}（${((1 - brTotal / rawTotal) * 100).toFixed(1)}% 缩减）`);
}
