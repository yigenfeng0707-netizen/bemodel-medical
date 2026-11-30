// 启动时账号运维覆盖（Secrets 驱动，对应 docs/账号安全加固清单.md P0-1/P0-2）：
// - SECURITY_ROTATE_HASHES：username=bcrypt哈希（cost≥12），逗号分隔多个账号
// - SECURITY_DELETE_USERS：逗号分隔的待删除用户名
// 环境变量在魔搭创空间 Secrets 配置，重启容器即生效；哈希不进仓库、不落盘、不打日志。
// 配置非法时 fail-closed：拒绝启动，避免"以为已加固实则未生效"。
import bcrypt from 'bcryptjs';
import { platform } from './db.js';

const USER_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const BCRYPT_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;
const MIN_COST = 12;

export function parseRotateSpec(spec) {
  const out = [];
  const seen = new Set();
  for (const seg of String(spec || '').split(',')) {
    const part = seg.trim();
    if (!part) continue;
    const i = part.indexOf('=');
    const username = i > 0 ? part.slice(0, i).trim() : '';
    const hash = i > 0 ? part.slice(i + 1).trim() : '';
    if (!USER_RE.test(username)) throw new Error(`SECURITY_ROTATE_HASHES 用户名非法：${username || '(空)'}`);
    if (!BCRYPT_RE.test(hash)) throw new Error(`SECURITY_ROTATE_HASHES 账号 ${username} 的 bcrypt 哈希格式非法`);
    const cost = parseInt(hash.split('$')[2], 10);
    if (cost < MIN_COST) throw new Error(`SECURITY_ROTATE_HASHES 账号 ${username} 的 bcrypt cost 须 ≥ ${MIN_COST}（当前 ${cost}）`);
    if (seen.has(username)) throw new Error(`SECURITY_ROTATE_HASHES 账号 ${username} 重复`);
    seen.add(username);
    out.push({ username, hash });
  }
  return out;
}

export function parseDeleteSpec(spec, rotated = []) {
  const out = [];
  for (const seg of String(spec || '').split(',')) {
    const username = seg.trim();
    if (!username) continue;
    if (!USER_RE.test(username)) throw new Error(`SECURITY_DELETE_USERS 用户名非法：${username}`);
    if (rotated.some(r => r.username === username)) throw new Error(`账号 ${username} 不能同时出现在轮换与删除列表`);
    out.push(username);
  }
  return out;
}

export async function applySecurityOverrides(env = process.env) {
  const rotates = parseRotateSpec(env.SECURITY_ROTATE_HASHES || '');
  const deletions = parseDeleteSpec(env.SECURITY_DELETE_USERS || '', rotates);
  if (!rotates.length && !deletions.length) return { rotated: [], deleted: [], skipped: true };

  const rotated = [];
  for (const { username, hash } of rotates) {
    const res = await platform.prepare('UPDATE bm_user SET password_hash=? WHERE username=?').run(hash, username);
    rotated.push({ username, matched: res.changes });
    console.log(`[BeModel][security] 已轮换账号密码：${username}（命中 ${res.changes} 行）`);
  }
  const deleted = [];
  for (const username of deletions) {
    const res = await platform.prepare('DELETE FROM bm_user WHERE username=?').run(username);
    deleted.push({ username, matched: res.changes });
    console.log(`[BeModel][security] 已删除账号：${username}（命中 ${res.changes} 行）`);
  }
  const remaining = await platform.prepare('SELECT username, role FROM bm_user ORDER BY username').all();
  console.log(`[BeModel][security] 当前账号：${remaining.map(u => `${u.username}(${u.role})`).join(', ') || '(无)'}`);
  return { rotated, deleted, skipped: false, remaining };
}

// 供本地生成符合校验规则的哈希（cost 固定 12，与清单 P1-9 一致）
export function hashPassword(plain) {
  return bcrypt.hashSync(plain, MIN_COST);
}