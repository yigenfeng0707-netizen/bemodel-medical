// 启动时账号运维覆盖（Secrets 驱动，对应 docs/账号安全加固清单.md P0-1/P0-2 与预置账号创建）：
// - SECURITY_ROTATE_HASHES：username=bcrypt哈希（cost≥12），逗号分隔多个账号
// - SECURITY_CREATE_USERS：username=role=bcrypt哈希（role 可省略默认 VIEWER），逗号分隔；已存在则跳过
// - SECURITY_DELETE_USERS：逗号分隔的待删除用户名
// 环境变量在魔搭创空间 Secrets 配置，重启容器即生效；哈希不进仓库、不落盘、不打日志。
// 配置非法时 fail-closed：拒绝启动，避免"以为已加固实则未生效"。
import bcrypt from 'bcryptjs';
import { platform } from './db.js';
import { logger } from './logger.js';

const USER_RE = /^[A-Za-z0-9._%+@-]{1,100}$/;
const ROLE_RE = /^(ADMIN|EDITOR|REVIEWER|VIEWER)$/;
const BCRYPT_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;
const MIN_COST = 12;

// SECURITY_CREATE_USERS：username=role=哈希 或 username=哈希（默认 VIEWER）
export function parseCreateSpec(spec, rotated = [], deletions = []) {
  const out = [];
  const seen = new Set();
  for (const seg of String(spec || '').split(',')) {
    const part = seg.trim();
    if (!part) continue;
    const i1 = part.indexOf('=');
    if (i1 <= 0) throw new Error(`SECURITY_CREATE_USERS 片段非法：${part || '(空)'}`);
    const i2 = part.indexOf('=', i1 + 1);
    const username = part.slice(0, i1).trim();
    let role = 'VIEWER';
    let hash = part.slice(i1 + 1).trim();
    if (i2 > i1) {
      role = part.slice(i1 + 1, i2).trim();
      hash = part.slice(i2 + 1).trim();
    }
    if (!USER_RE.test(username)) throw new Error(`SECURITY_CREATE_USERS 用户名非法：${username || '(空)'}`);
    if (!ROLE_RE.test(role)) throw new Error(`SECURITY_CREATE_USERS 角色非法：${role}`);
    if (!BCRYPT_RE.test(hash)) throw new Error(`SECURITY_CREATE_USERS 账号 ${username} 的 bcrypt 哈希格式非法`);
    if (parseInt(hash.split('$')[2], 10) < MIN_COST) throw new Error(`SECURITY_CREATE_USERS 账号 ${username} 的 bcrypt cost 须 ≥ ${MIN_COST}（当前 ${parseInt(hash.split('$')[2], 10)}）`);
    if (seen.has(username)) throw new Error(`SECURITY_CREATE_USERS 账号 ${username} 重复`);
    if (rotated.some(r => r.username === username)) throw new Error(`账号 ${username} 不能同时出现在创建与轮换列表`);
    if (deletions.includes(username)) throw new Error(`账号 ${username} 不能同时出现在创建与删除列表`);
    seen.add(username);
    out.push({ username, role, hash });
  }
  return out;
}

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
  const creates = parseCreateSpec(env.SECURITY_CREATE_USERS || '', rotates, deletions);
  if (!rotates.length && !deletions.length && !creates.length) return { rotated: [], created: [], deleted: [], skipped: true };

  const rotated = [];
  for (const { username, hash } of rotates) {
    const res = await platform.prepare('UPDATE bm_user SET password_hash=? WHERE username=?').run(hash, username);
    rotated.push({ username, matched: res.changes });
    logger.info('account password rotated', { username, matched: res.changes });
  }
  const created = [];
  // UPSERT：Secret 为账号真相源，每次启动把密码/角色对齐到 Secret 值（容器重建数据重置后仍固定可用）
  const ins = platform.prepare(`INSERT INTO bm_user(username, password_hash, display_name, role) VALUES (?,?,?,?)
    ON CONFLICT(username) DO UPDATE SET password_hash=EXCLUDED.password_hash, role=EXCLUDED.role`);
  for (const { username, role, hash } of creates) {
    const res = await ins.run(username, hash, username.split('@')[0], role);
    created.push({ username, role, upserted: res.changes });
    logger.info('account created or aligned', { username, role });
  }
  const deleted = [];
  for (const username of deletions) {
    const res = await platform.prepare('DELETE FROM bm_user WHERE username=?').run(username);
    deleted.push({ username, matched: res.changes });
    logger.info('account deleted', { username, matched: res.changes });
  }
  const remaining = await platform.prepare('SELECT username, role FROM bm_user ORDER BY username').all();
  logger.info('current accounts', { accounts: remaining.map(u => `${u.username}(${u.role})`).join(', ') || '(none)' });
  return { rotated, created, deleted, skipped: false, remaining };
}

// 供本地生成符合校验规则的哈希（cost 固定 12，与清单 P1-9 一致）
export function hashPassword(plain) {
  return bcrypt.hashSync(plain, MIN_COST);
}