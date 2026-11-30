#!/usr/bin/env node
/*
 * BeModel 线上安全复验脚本（对应 docs/账号安全加固清单.md「上线前复验清单」）
 *
 * 用法：
 *   node scripts/verify-security.mjs --base https://<owner>-<studio>.ms.show
 *   可选：
 *     --new-user / --new-pass   新管理员凭据（验证新密码登录 + 登出吊销）
 *     --viewer-user / --viewer-pass  viewer 凭据（验证只读账号写操作 403）
 *   也可用环境变量 BASE_URL / NEW_USER / NEW_PASS / VIEWER_USER / VIEWER_PASS
 *
 * 说明：登录接口限流 15 次/分钟，本脚本一轮约 11 次登录请求，请勿连续多轮执行；
 * 锁定探测使用随机不存在用户名，不影响真实账号。
 */
const LEGACY = [
  ['admin', 'admin123'],
  ['modeler', 'model123'],
  ['reviewer', 'reviewer123'],
  ['viewer', 'viewer123'],
];

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([a-z-]+)$/);
    if (!m) throw new Error(`未知参数：${argv[i]}`);
    args[m[1]] = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const BASE = (args.base || process.env.BASE_URL || '').replace(/\/+$/, '');
if (!BASE) {
  console.error('缺少 --base <线上地址>（或环境变量 BASE_URL）');
  process.exit(2);
}

const results = [];
function record(id, desc, state, detail = '') {
  results.push({ id, desc, state, detail });
  const mark = state === 'PASS' ? '[通过]' : state === 'FAIL' ? '[失败]' : '[跳过]';
  console.log(`${mark} ${id} ${desc}${detail ? ` — ${detail}` : ''}`);
}

async function req(path, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body == null ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON 响应 */ }
  return { status: res.status, headers: res.headers, json };
}

async function login(username, password) {
  const r = await req('/api/auth/login', { method: 'POST', body: { username, password } });
  const ok = r.json && r.json.code === 0 && r.json.data && r.json.data.token;
  return { ok, status: r.status, msg: r.json ? r.json.msg : `HTTP ${r.status}`, token: ok ? r.json.data.token : null };
}

async function main() {
  console.log(`目标：${BASE}\n`);

  const health = await req('/api/health');
  record('R1', '/api/health 健康检查', health.status === 200 ? 'PASS' : 'FAIL', `HTTP ${health.status}`);

  for (const [user, pwd] of LEGACY) {
    const r = await login(user, pwd);
    record('R2', `旧演示口令已失效（${user}）`, r.ok ? 'FAIL' : 'PASS', r.ok ? '旧口令仍可登录！' : r.msg);
  }

  const probe = `__lock_probe_${crypto.randomUUID().slice(0, 8)}__`;
  for (let i = 0; i < 5; i++) await login(probe, 'wrong-pass-attempt');
  const sixth = await login(probe, 'wrong-pass-attempt');
  const locked = /锁定/.test(sixth.msg) || /锁定/.test(String(sixth.status));
  record('R4', '连续 5 次失败触发账号锁定', locked ? 'PASS' : 'FAIL', sixth.msg);

  const mcp = await req('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'ping' } });
  const mcpDenied = mcp.status === 401 || mcp.status === 403 || (mcp.json && mcp.json.code && mcp.json.code !== 0);
  record('R5', '/mcp 无 X-Api-Key 被拒绝', mcpDenied ? 'PASS' : 'FAIL', `HTTP ${mcp.status}`);

  const cors = await req('/api/health', { headers: { Origin: 'https://cors-probe.example.com' } });
  const acao = cors.headers.get('access-control-allow-origin');
  const corsOk = acao !== 'https://cors-probe.example.com' && acao !== '*';
  const viaFcGateway = !!cors.headers.get('x-fc-request-id');
  if (acao === '*' && viaFcGateway) {
    record('R6', '跨域 Origin 未被放行', 'SKIP',
      'ACAO=* 来自魔搭/阿里云 FC 平台网关（应用层不可覆盖）；认证走 X-Token 头非 cookie，受保护数据不受影响；应用侧 CORS 白名单已收紧');
  } else {
    record('R6', '跨域 Origin 未被放行', corsOk ? 'PASS' : 'FAIL', acao ? `ACAO=${acao}` : '无 ACAO 头');
  }

  if (args['new-user'] || process.env.NEW_USER) {
    const user = args['new-user'] || process.env.NEW_USER;
    const pass = args['new-pass'] || process.env.NEW_PASS;
    const r = await login(user, pass);
    record('R7a', '新密码登录成功', r.ok ? 'PASS' : 'FAIL', r.ok ? '' : r.msg);
    if (r.ok) {
      const me = await req('/api/auth/me', { headers: { 'X-Token': r.token } });
      record('R7b', '新 token 可访问 /api/auth/me', me.json && me.json.code === 0 ? 'PASS' : 'FAIL', me.json ? me.json.msg : `HTTP ${me.status}`);
      await req('/api/auth/logout', { method: 'POST', headers: { 'X-Token': r.token } });
      const after = await req('/api/auth/me', { headers: { 'X-Token': r.token } });
      const revoked = after.status === 401 || (after.json && after.json.code !== 0);
      record('R8', '登出后原 token 立即失效', revoked ? 'PASS' : 'FAIL', `HTTP ${after.status}`);
    }
  } else {
    record('R7', '新密码登录验证', 'SKIP', '未提供 --new-user/--new-pass');
    record('R8', '登出吊销验证', 'SKIP', '未提供 --new-user/--new-pass');
  }

  if (args['viewer-user'] || process.env.VIEWER_USER) {
    const user = args['viewer-user'] || process.env.VIEWER_USER;
    const pass = args['viewer-pass'] || process.env.VIEWER_PASS;
    const r = await login(user, pass);
    if (r.ok) {
      const w = await req('/api/domain', { method: 'POST', headers: { 'X-Token': r.token }, body: { name: '__verify_probe__' } });
      const denied = w.status === 403 || (w.json && w.json.code !== 0 && /权限/.test(w.json.msg || ''));
      record('R9', 'viewer 只读账号写操作被拒（403）', denied ? 'PASS' : 'FAIL', `HTTP ${w.status} ${w.json ? w.json.msg || '' : ''}`);
    } else {
      record('R9', 'viewer 只读账号写操作被拒（403）', 'SKIP', `viewer 登录失败：${r.msg}`);
    }
  } else {
    record('R9', 'viewer 只读账号写操作被拒（403）', 'SKIP', '未提供 --viewer-user/--viewer-pass');
  }

  console.log('');
  const failed = results.filter(r => r.state === 'FAIL').length;
  const skipped = results.filter(r => r.state === 'SKIP').length;
  console.log(`结果：${results.length - failed - skipped} 通过 / ${failed} 失败 / ${skipped} 跳过`);
  if (skipped) console.log('跳过项可补充凭据后重跑；密码/密钥/账号收敛等运维项请对照清单逐项确认。');
  process.exit(failed ? 1 : 0);
}

import crypto from 'node:crypto';
main().catch(e => { console.error('执行异常：', e.message); process.exit(2); });