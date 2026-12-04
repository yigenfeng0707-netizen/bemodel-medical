import express from 'express';
import fs from 'node:fs';
import path from 'node:path';

// ---------- 前端静态资源托管（预压缩 + 长缓存 + SPA 回退） ----------
// 生产形态是「后端同端口托管前端」，前面没有 nginx 做压缩；
// 构建期由 web/scripts/precompress.mjs 为产物生成 .br/.gz 副本，这里按 Accept-Encoding 优先返回预压缩副本。
const PRECOMPRESSIBLE = /\.(js|mjs|css|html|svg|json|map|txt|xml|woff2?)$/i;
const MIME_BY_EXT = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
// Content-Encoding 必须是标准内容编码名：.gz 副本对应 gzip（不能直接去掉点写成 gz，客户端不认）
const ENCODING_BY_SUFFIX = { '.br': 'br', '.gz': 'gzip' };

// `..` 段路径（含 %2e 编码写法）不可能是合法的静态资源请求：下面各层对它都只是「不命中就放行」，
// 放到最后会被 SPA 回退当成深链返回 200，所以在最前面统一拒绝
const DOT_SEGMENT = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
function hasDotSegment(rawPath) {
  try { return DOT_SEGMENT.test(decodeURIComponent(rawPath)); } catch { return false; }
}

// 内容哈希资源长缓存，index.html 每次协商，其余短缓存
function cacheControlFor(urlPath) {
  if (urlPath.startsWith('/assets/')) return 'public, max-age=31536000, immutable';
  if (urlPath.endsWith('.html')) return 'no-cache';
  return 'public, max-age=3600';
}

/** 按 Accept-Encoding 选取预压缩副本（br 优先于 gzip）；没有可用副本或越出 root 返回 null */
export function pickPrecompressed(root, urlPath, acceptEncoding) {
  const ae = acceptEncoding || '';
  const candidates = [];
  if (/\bbr\b/.test(ae)) candidates.push('.br');
  if (/\bgzip\b/.test(ae)) candidates.push('.gz');
  // 防目录穿越：解析后必须仍在 root 目录内（带分隔符比较，避免 dist 放行 dist-evil 这类同前缀兄弟目录）
  const base = path.resolve(root) + path.sep;
  for (const suffix of candidates) {
    const file = path.join(root, urlPath + suffix);
    if (!path.resolve(file).startsWith(base)) continue;
    if (!fs.existsSync(file)) continue;
    return { file, encoding: ENCODING_BY_SUFFIX[suffix] };
  }
  return null;
}

// Vary 只追加不覆盖：cors 中间件已写入 Vary: Origin，直接 setHeader 会把它冲掉
function appendVary(res, value) {
  const current = res.getHeader('Vary');
  const list = (Array.isArray(current) ? current.join(',') : String(current || ''))
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (!list.some((v) => v.toLowerCase() === value.toLowerCase())) list.push(value);
  res.setHeader('Vary', list.join(', '));
}

function sendPrecompressed(res, hit, cacheControl, contentType) {
  res.setHeader('Content-Encoding', hit.encoding);
  appendVary(res, 'Accept-Encoding');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', cacheControl);
  return res.sendFile(hit.file);
}

/** 预压缩产物优先：命中直接返回，否则交给后续 express.static 回落原文件 */
function precompressedAssets(root) {
  return (req, res, next) => {
    let urlPath;
    try { urlPath = decodeURIComponent(req.path); } catch { return next(); }
    if (!PRECOMPRESSIBLE.test(urlPath)) return next();
    const hit = pickPrecompressed(root, urlPath, req.headers['accept-encoding']);
    if (!hit) return next();
    return sendPrecompressed(res, hit, cacheControlFor(urlPath), MIME_BY_EXT[path.extname(urlPath).toLowerCase()] || 'application/octet-stream');
  };
}

/**
 * 挂载前端静态资源（须在全部 API 路由之后调用），顺序：
 *   拒绝 `..` 段路径 → 预压缩副本 → /assets 内容哈希资源长缓存 → 其余静态文件 → SPA history 回退
 */
export function mountFrontend(app, webDist) {
  app.use((req, res, next) => (hasDotSegment(req.path) ? res.sendStatus(403) : next()));
  app.use(precompressedAssets(webDist));
  app.use('/assets', express.static(path.join(webDist, 'assets'), {
    maxAge: '365d', immutable: true,
    // 同一 URL 会按 Accept-Encoding 返回压缩/原始两种表示，缓存键必须带上
    setHeaders(res) { appendVary(res, 'Accept-Encoding'); },
  }));
  app.use(express.static(webDist, {
    maxAge: '1h',
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
      appendVary(res, 'Accept-Encoding');
    },
  }));
  // Express 5 不再支持 '*' 通配路由，用正则中间件实现 SPA history 回退
  app.get(/^(?!\/api\/|\/mcp).*/, (req, res) => {
    const hit = pickPrecompressed(webDist, '/index.html', req.headers['accept-encoding']);
    if (hit) return sendPrecompressed(res, hit, 'no-cache', MIME_BY_EXT['.html']);
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(path.join(webDist, 'index.html'));
  });
}
