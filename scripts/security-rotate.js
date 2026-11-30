#!/usr/bin/env node
'use strict';
/*
 * BeModel 账号密码轮换辅助脚本（对应 docs/账号安全加固清单.md P0-1 / P1-9）
 *
 * 用法：
 *   node scripts/security-rotate.js                              # 为全部演示账号生成强密码
 *   node scripts/security-rotate.js --only admin,viewer          # 只为指定账号生成
 *   node scripts/security-rotate.js --user admin --password 'Xx9!...'  # 手动指定口令
 *   node scripts/security-rotate.js --out rotate.sql             # SQL 写入文件（仅含 bcrypt 哈希）
 *
 * 安全约定：
 *   - 明文口令只在终端输出一次，不写入任何文件，请立即保存到密码管理器
 *   - SQL 仅含 bcrypt 哈希（cost=12），可安全落盘
 *   - 种子逻辑为 ON CONFLICT DO NOTHING，服务重启不会覆盖轮换后的密码
 *   - 轮换后无需重启服务（登录时实时查库校验）
 */
const { createRequire } = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const requireFromServer = createRequire(path.join(__dirname, '..', 'server', 'package.json'));
const bcrypt = requireFromServer('bcryptjs');
const COST = 12;

const ALL_ACCOUNTS = ['admin', 'modeler', 'reviewer', 'viewer'];

function parseArgs(argv) {
  const args = { only: null, user: null, password: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--only') args.only = argv[++i];
    else if (a === '--user') args.user = argv[++i];
    else if (a === '--password') args.password = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  return args;
}

const ALPHABET = {
  lower: 'abcdefghjkmnpqrstuvwxyz',
  upper: 'ABCDEFGHJKMNPQRSTUVWXYZ',
  digit: '23456789',
  symbol: '!@#$%^&*-_=+?',
};

function genPassword(len = 16) {
  const all = Object.values(ALPHABET).join('');
  const rand = (set) => set[crypto.randomInt(set.length)];
  const chars = Object.values(ALPHABET).map(rand);
  while (chars.length < len) chars.push(rand(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function checkStrength(username, pwd) {
  const problems = [];
  if (pwd.length < 12) problems.push('长度不足 12 位');
  if (pwd.toLowerCase().includes(username.toLowerCase())) problems.push('包含用户名');
  if (/123|abc|password|admin/i.test(pwd)) problems.push('包含弱口令模式');
  return problems;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(fs.readFileSync(__filename, 'utf8').match(/\/\*[\s\S]*?\*\//)[0]);
    return;
  }

  let accounts;
  if (args.user) {
    accounts = [{ username: args.user, password: args.password }];
    if (!args.password) throw new Error('--user 需配合 --password 使用（或省略 --user 批量生成）');
  } else {
    const list = args.only ? args.only.split(',').map(s => s.trim()).filter(Boolean) : ALL_ACCOUNTS;
    for (const name of list) if (!ALL_ACCOUNTS.includes(name)) {
      throw new Error(`未知账号 ${name}，可选：${ALL_ACCOUNTS.join(', ')}`);
    }
    accounts = list.map(username => ({ username, password: genPassword(16) }));
  }

  console.log('========== 明文口令（仅显示一次，请立即保存） ==========');
  for (const { username, password } of accounts) {
    const problems = checkStrength(username, password);
    if (problems.length) throw new Error(`账号 ${username} 的口令不满足策略：${problems.join('、')}`);
    console.log(`  ${username}: ${password}`);
  }
  console.log('========================================================');

  const sqlLines = [
    '-- 密码轮换 SQL（仅含 bcrypt 哈希，cost=12；生成时间见文件时间戳）',
    '-- 执行方式：进入运行中的容器后执行，例如',
    '--   docker exec -i <容器> psql -U <PG_USER> -d <库名> < rotate.sql',
    ...accounts.map(({ username, password }) =>
      `UPDATE bm_user SET password_hash='${bcrypt.hashSync(password, COST)}' WHERE username='${username}';`),
    '-- 验证：用新密码登录返回 token；旧密码返回「用户名或密码错误」',
  ];
  const sql = sqlLines.join('\n') + '\n';

  if (args.out) {
    fs.writeFileSync(args.out, sql, { mode: 0o600 });
    console.log(`\nSQL 已写入 ${args.out}（权限 600，仅含哈希；执行后请删除或妥善保管）`);
  } else {
    console.log('\n========== 待执行 SQL ==========');
    console.log(sql);
  }

  console.log('后续步骤提醒：');
  console.log('  1. 执行 SQL 后用新密码登录验证');
  console.log('  2. 公网建议只保留只读账号（删除 admin/modeler/reviewer，见清单 P0-2）');
  console.log('  3. 同步轮换 JWT_SECRET / APP_SECRET_KEY 强制旧会话失效（见清单 P0-3）');
  console.log('  4. 全部完成后运行 scripts/verify-security.mjs --base <线上地址> 复验');
}

main();