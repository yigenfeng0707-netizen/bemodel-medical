#!/usr/bin/env node
'use strict';
/*
 * 生成 SECURITY_CREATE_USERS 规格行（可直接粘入 GitHub Secrets / 魔搭空间 Secrets）
 * 用法：
 *   node scripts/gen-account.js --user admin --role ADMIN             # 生成随机强密码
 *   node scripts/gen-account.js --user demo --role VIEWER --password 'Bm-Tester-2026!'
 *   node scripts/gen-account.js --user a@b.com --role VIEWER          # 邮箱用户名
 * 输出：
 *   明文密码（仅终端一次） + 一行 "username=ROLE=bcrypt哈希"
 */
const { createRequire } = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const req = createRequire(path.join(__dirname, '..', 'server', 'package.json'));
const bcrypt = req('bcryptjs');
const COST = 12;
const ROLE_RE = /^(ADMIN|EDITOR|REVIEWER|VIEWER)$/;
const USER_RE = /^[A-Za-z0-9._%+@-]{1,100}$/;

function parseArgs(argv) {
  const a = { role: 'VIEWER', user: null, password: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--user') a.user = argv[++i];
    else if (argv[i] === '--role') a.role = argv[++i];
    else if (argv[i] === '--password') a.password = argv[++i];
    else if (argv[i] === '--help' || argv[i] === '-h') a.help = true;
    else throw new Error(`未知参数：${argv[i]}`);
  }
  return a;
}

const ALPHABET = {
  lower: 'abcdefghjkmnpqrstuvwxyz', upper: 'ABCDEFGHJKMNPQRSTUVWXYZ',
  digit: '23456789', symbol: '!@#$%^&*-_=+?',
};
function genPassword(len = 16) {
  const all = Object.values(ALPHABET).join('');
  const r = (s) => s[crypto.randomInt(s.length)];
  const chars = Object.values(ALPHABET).map(r);
  while (chars.length < len) chars.push(r(all));
  for (let i = chars.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

const args = parseArgs(process.argv.slice(2));
if (args.help) { console.log(fs.readFileSync(__filename, 'utf8').match(/\/\*[\s\S]*?\*\//)[0]); process.exit(0); }
if (!args.user) throw new Error('缺少 --user');
if (!USER_RE.test(args.user)) throw new Error(`用户名非法：${args.user}`);
if (!ROLE_RE.test(args.role)) throw new Error(`角色非法：${args.role}（ADMIN/EDITOR/REVIEWER/VIEWER）`);

const pwd = args.password || genPassword(16);
if (pwd.length < 12) throw new Error('密码至少 12 位');
const hash = bcrypt.hashSync(pwd, COST);

console.log('========== 明文密码（仅显示一次，请立即保存） ==========');
console.log(`${args.user} / ${pwd}（${args.role}）`);
console.log('========================================================');
console.log('SECURITY_CREATE_USERS 规格行（可拼接逗号分隔多个账号）：');
console.log(`${args.user}=${args.role}=${hash}`);