/**
 * 结构化 JSON 行日志（R3-1）：零依赖，每行一个 JSON 对象写入 stdout/stderr。
 * 平台日志查看器按行展示，JSON 化后可被采集器直接解析；字段约定：
 *   t 时间（ISO） / lvl 级别 / msg 消息 / req 请求摘要 / err 错误摘要 / 其余业务字段原样
 * 脱敏：字段名命中 password/token/secret/key/authorization/credential 一律输出 [redacted]，
 * 对象字段递归一层脱敏。消息文本由调用方负责不含密钥（现有 console 文案均不含）。
 * 级别过滤：LOG_LEVEL 环境变量（debug|info|warn|error，默认 info），低于该级别的日志不输出。
 */

import crypto from 'node:crypto';

const SENSITIVE_KEY = /pass(word)?|token|secret|api[-_]?key|authorization|credential/i;
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const minLevel = LEVELS[String(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;

export function redactFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (SENSITIVE_KEY.test(k)) out[k] = '[redacted]';
    else if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = redactFields(v);
    else out[k] = v;
  }
  return out;
}

function write(level, msg, fields) {
  if (LEVELS[level] < minLevel) return;
  const line = JSON.stringify({ t: new Date().toISOString(), lvl: level, msg, ...redactFields(fields) });
  if (level === 'error') console.error(line);
  else console.log(line);
}

export const logger = {
  debug: (msg, fields = {}) => write('debug', msg, fields),
  info: (msg, fields = {}) => write('info', msg, fields),
  warn: (msg, fields = {}) => write('warn', msg, fields),
  error: (msg, fields = {}) => write('error', msg, fields),
};

/** 请求摘要字段：请求日志与错误日志共用同一形状，便于按 req.id 串联 */
export function requestFields(req, extra = {}) {
  return {
    id: req?.id, method: req?.method, path: req?.path,
    status: extra.status, duration_ms: extra.duration_ms, ip: req?.ip,
  };
}

/** 错误摘要字段：只取 name/message/stack，不序列化整个 Error（可能带自定义字段） */
export function errorFields(err) {
  return err ? { name: err.name, message: err.message, stack: err.stack } : {};
}

/** 请求 ID + 请求日志中间件（R3-1）：分配短随机 ID 并在响应头 X-Request-Id 回带，结束时记录方法/路径/状态/耗时/客户端 IP。挂载点：解析器之后、鉴权之前——401/403 的请求同样有 ID 与日志。 */
export function requestLogger() {
  const randomId = () => crypto.randomBytes(8).toString('hex');
  return (req, res, next) => {
    req.id = randomId();
    res.setHeader('X-Request-Id', req.id);
    const start = Date.now();
    res.on('finish', () => {
      logger.info('request', { req: requestFields(req, { status: res.statusCode, duration_ms: Date.now() - start }) });
    });
    next();
  };
}

/** 统一错误处理器（R3-2）：HTTP 200 + code 信封保持不变（前端依赖），非业务异常记结构化日志并带请求 ID */
export function errorHandler() {
  return (err, req, res, next) => {
    if (!err) return next();
    const msg = err.name === 'BizException' || err.type === 'entity.parse.failed' ? (err.message || '请求错误') : `系统异常: ${err.message}`;
    if (err.name !== 'BizException') logger.error('route error', { req: requestFields(req), err: errorFields(err) });
    res.status(200).json({ code: 500, msg, data: null });
  };
}
