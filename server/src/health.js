import { ok } from './common.js';
import { config } from './config.js';

/**
 * GET /api/health 的响应体。build 是构建标识（CI 经 server/.env 注入 BUILD_SHA，见 deploy.yml）：
 * 部署工作流轮询到 build 等于本次 commit 才判定新实例已在线——纯后端改动不改变前端入口 hash，
 * 只比对入口 hash 会让旧实例立刻满足条件，CI 在平台重建镜像期间就报成功。
 */
export function healthPayload({ buildSha = config.buildSha, llmConfigured = false } = {}) {
  return ok({
    status: 'up',
    llm: llmConfigured ? 'configured' : 'degraded',
    build: buildSha,
    time: new Date().toISOString(),
  });
}
