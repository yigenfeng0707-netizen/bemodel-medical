import { Worker } from 'node:worker_threads';
import os from 'node:os';
import { logger, errorFields } from './logger.js';

// ---------- bcrypt worker 线程池 ----------
// 背景（R5-4 压测发现）：bcryptjs 单次 compare(cost 12) 是 ~200-900ms 的连续 CPU 块，
// 其异步 API 也只在块间 setImmediate 让出——并发登录实测事件循环最大连续阻塞 10 秒，
// 期间包括读接口在内的整个服务无响应。同步/异步都救不了，只能挪出主线程。
//
// 池大小留一核给主线程（事件循环 + PG/网络 IO），上限 8 防止小机器过度并行。
const SIZE = Math.max(2, Math.min(8, os.cpus().length - 1));
const workerUrl = new URL('./bcryptWorker.js', import.meta.url);

const workers = [];
const idle = [];
const waiting = [];
const pending = new Map();
let seq = 0;
let broken = false;

function spawn() {
  const w = new Worker(workerUrl);
  w.on('message', ({ id, result, err }) => {
    const task = pending.get(id);
    pending.delete(id);
    idle.push(w);
    drain();
    if (task) (err ? task.reject(new Error(err)) : task.resolve(result));
  });
  w.on('error', (err) => {
    logger.error('bcrypt worker error', errorFields(err));
    // 崩溃的 worker：拒绝其在途任务并补位，池继续服务
    for (const [id, task] of pending) { task.reject(err); pending.delete(id); }
    let i = workers.indexOf(w);
    if (i >= 0) workers.splice(i, 1);
    i = idle.indexOf(w);
    if (i >= 0) idle.splice(i, 1);
    while (workers.length < SIZE) spawn();
    drain();
  });
  // 注意顺序：'message' 监听器会 ref worker，必须在注册监听器之后再 unref，
  // 否则 worker 会阻止进程退出（测试进程挂起不退出的根因）
  w.unref();
  workers.push(w);
  idle.push(w);
}

function drain() {
  while (idle.length && waiting.length) {
    const w = idle.pop();
    const task = waiting.shift();
    pending.set(task.id, task);
    w.postMessage({ id: task.id, op: task.op, ...task.args });
  }
}

function submit(op, args) {
  if (broken) return Promise.reject(new Error('bcrypt pool unavailable'));
  const task = { id: ++seq, op, args };
  task.promise = new Promise((resolve, reject) => { task.resolve = resolve; task.reject = reject; });
  waiting.push(task);
  while (workers.length < SIZE) spawn();
  drain();
  return task.promise;
}

export const bcryptCompare = (password, hash) => submit('compare', { password, hash });
export const bcryptHash = (password, cost) => submit('hash', { password, cost });
