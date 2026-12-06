/**
 * 优雅停机：停止接收新连接 → 等进行中的请求结束（最多 timeoutMs）→ 关闭连接池 → 退出。
 * 平台重建时会直接替换容器，这里保证被替换的瞬间进行中的请求有机会完成。
 * 依赖全部由参数注入，便于单测（exit 可替换为记录函数）。
 */
import { logger } from './logger.js';

export function createShutdown({
  server,
  close,
  timeoutMs = 20000,
  exit = (code) => process.exit(code),
  log = (msg) => logger.info('shutdown', { detail: msg }),
} = {}) {
  let started = false;
  let finished = false;
  let inFlight = 0;
  let finish = () => {};

  // 进行中的请求计数。先于业务处理注册：停机期间到达的请求才能在处理前就带上 Connection: close。
  // 响应的 close 在发完或连接被中断时都会触发，且只触发一次
  server.prependListener('request', (req, res) => {
    if (started && !res.headersSent) res.setHeader('Connection', 'close');
    inFlight++;
    res.once('close', () => {
      inFlight--;
      if (started && inFlight === 0) drained();
    });
  });

  // 不能靠 server.close 的回调来判断收尾：它要等每条 keep-alive 连接各自超时才触发，
  // 期间网关还会继续在旧连接上发请求。改为进行中的请求排空后，主动关掉空闲连接
  function drained() {
    server.closeIdleConnections?.();
    finish();
  }

  return function shutdown(reason) {
    if (started) return false;
    started = true;
    log(`[BeModel] 收到 ${reason}：停止接收新请求，等待进行中的请求（最多 ${Math.round(timeoutMs / 1000)} 秒）`);
    const force = setTimeout(() => {
      finished = true; // 断开连接会触发排空回调，不能再走正常退出
      log('[BeModel] 等待进行中的请求超时，强制退出');
      server.closeAllConnections?.();
      exit(1);
    }, timeoutMs);
    force.unref?.();
    finish = async () => {
      if (finished) return;
      finished = true;
      clearTimeout(force);
      try {
        await close();
      } catch (e) {
        log(`[BeModel] 关闭连接池出错：${e.message}`);
      }
      log('[BeModel] 已优雅退出');
      exit(0);
    };
    // 停止接收新连接，并立即关闭当前空闲的 keep-alive 连接；存量连接上进行中的请求处理完为止
    server.close(() => {});
    if (inFlight === 0) drained();
    return true;
  };
}
