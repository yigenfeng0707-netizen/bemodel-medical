import express from 'express';
import { ok, secretEquals } from './common.js';
import { config } from './config.js';

/**
 * GET /api/health 的响应体。build 是构建标识（CI 经 server/.env 注入 BUILD_SHA，见 deploy.yml）：
 * 部署工作流轮询到 build 等于本次 commit 才判定新实例已在线——纯后端改动不改变前端入口 hash，
 * 只比对入口 hash 会让旧实例立刻满足条件，CI 在平台重建镜像期间就报成功。
 * registration：自助注册是否开放（R4-5，D3 决策默认关闭）——登录页据此显隐注册入口。
 */
export function healthPayload({ buildSha = config.buildSha, llmConfigured = false, registration = false } = {}) {
  return ok({
    status: 'up',
    llm: llmConfigured ? 'configured' : 'degraded',
    registration: !!registration,
    build: buildSha,
    time: new Date().toISOString(),
  });
}

/**
 * GET /api/ready 的响应体：db 表示平台库是否可达。
 * 存活与就绪分开：进程活着但数据库连不上时，/api/health 仍然正常，由 /api/ready 报告 503，监控才能区分这两种故障。
 */
export function readyPayload({ dbUp, buildSha = config.buildSha } = {}) {
  return ok({ db: dbUp ? 'up' : 'down', build: buildSha });
}

/**
 * 就绪探针：对平台库执行一次最简查询。出错或超时都按「未就绪」处理，绝不抛出——
 * 探针本身不能成为故障源。超时后那次查询仍在后台结束，不影响结果。
 */
export async function readinessProbe({ query, timeoutMs = 2000 } = {}) {
  if (typeof query !== 'function') return false;
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => query('SELECT 1')).then(() => true, () => false),
      // 定时器必须保持引用（不能 unref）：查询卡住时它是唯一排定的事件循环任务，
      // unref 会让循环提前排空、定时器永不触发（Linux 上的 node:test 会以
      // 「Promise resolution is still pending」取消整个文件）。它最多存活 timeoutMs，
      // 查询正常结束时由 finally 清掉，不会拖住进程收尾。
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * GET /api/diag/xff 的响应体：反向代理对客户端地址头的改写情况（用于确定 trust proxy 的跳数）。
 * ip / ips 是当前 trust proxy 设置下 Express 解析出的客户端地址，调整该设置后再请求一次即可对照。
 */
export function diagXffPayload({ remoteAddress, headers = {}, trustProxy, ip = null, ips = [] } = {}) {
  return ok({
    remoteAddress: remoteAddress || null,
    xForwardedFor: headers['x-forwarded-for'] || null,
    xRealIp: headers['x-real-ip'] || null,
    trustProxy: trustProxy === undefined ? null : trustProxy,
    ip,
    ips,
  });
}

/**
 * 探针路由（挂载于 /api，三条路径都免登录，见 auth.js 的 authorize 白名单）：
 * - /health    存活探针：进程在就返回 200，附带构建标识
 * - /ready     就绪探针：平台库不可达时返回 503
 * - /diag/xff  转发链诊断：未配置 diagToken 时路由根本不注册（与不存在的地址行为一致），
 *              令牌不匹配返回 403
 * 依赖全部由参数注入（数据库探针、LLM 状态、trust proxy 取值），便于不启动数据库直接单测。
 */
export function probeRouter({
  llmConfigured = () => false,
  dbProbe,
  diagToken = config.diagToken,
  trustProxy = () => undefined,
  registrationEnabled = () => false,
} = {}) {
  const router = express.Router();
  router.get('/health', (req, res) => {
    res.json(healthPayload({ llmConfigured: !!llmConfigured(), registration: !!registrationEnabled() }));
  });
  router.get('/ready', async (req, res) => {
    const dbUp = await readinessProbe({ query: dbProbe });
    res.status(dbUp ? 200 : 503).json(readyPayload({ dbUp }));
  });
  if (diagToken) {
    router.get('/diag/xff', (req, res) => {
      if (!secretEquals(req.headers['x-diag-token'] || '', diagToken)) {
        return res.status(403).json({ code: 403, msg: '诊断令牌无效', data: null });
      }
      res.json(diagXffPayload({
        remoteAddress: req.socket.remoteAddress,
        headers: req.headers,
        trustProxy: trustProxy(),
        ip: req.ip,
        ips: req.ips,
      }));
    });
  }
  return router;
}
