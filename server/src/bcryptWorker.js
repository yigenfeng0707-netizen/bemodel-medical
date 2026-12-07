import { parentPort } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

// bcrypt worker：在线程内执行同步 bcrypt（线程内同步无碍，主线程事件循环不被阻塞）
parentPort.on('message', ({ id, op, password, hash, cost }) => {
  try {
    const result = op === 'compare' ? bcrypt.compareSync(password, hash) : bcrypt.hashSync(password, cost);
    parentPort.postMessage({ id, result });
  } catch (err) {
    parentPort.postMessage({ id, err: (err && err.message) || String(err) });
  }
});
