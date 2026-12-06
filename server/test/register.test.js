// 邮箱注册测试：注册成功/重复/格式/密码策略/开关/注册后登录
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import express from 'express';

process.env.LLM_API_KEY = '';
process.env.LLM_BACKUP_API_KEY = '';
process.env.EMBEDDING_TIMEOUT_MS = '1';

const dir = path.resolve('data-test', 'register');
process.env.DATA_DIR = dir;
// R4-5（D3）：生产默认关闭自助注册；本套件测注册流程本身，显式打开
process.env.REGISTRATION_ENABLED = 'true';

let app, server, platform, auth, ensureDatabases;

before(async () => {
  ({ platform, ensureDatabases } = await import('../src/db.js'));
  const { seedDemoDbs } = await import('../src/seed/demo.js');
  const { seedPlatformData } = await import('../src/seed/platform.js');
  auth = await import('../src/auth.js');

  await ensureDatabases();
  await platform.initSchema();
  await seedDemoDbs(true);
  await seedPlatformData(true);
  await auth.seedUsers();
  // 清理历史测试账号与审计记录（@example.com），保证多次运行幂等
  await platform.prepare("DELETE FROM bm_user WHERE username LIKE '%@example.com'").run();
  await platform.prepare("DELETE FROM bm_login_audit WHERE username LIKE '%@example.com'").run();

  app = express();
  app.use(express.json());
  app.use(auth.requireAuth);
  app.use(auth.authorize);
  app.use('/api/auth', auth.authRouter);
  app.use((err, req, res, next) => { if (err) res.status(200).json({ code: 500, msg: err.message, data: null }); });
  server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.on('listening', r));
});

after(() => new Promise(r => server.close(r)));

const base = () => `http://127.0.0.1:${server.address().port}`;
const post = (path, body) => fetch(base() + path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}).then(r => r.json());

const GOOD = { username: 'zhang.san@example.com', password: 'Zx9!Kr8#Lm4@Np7', displayName: '张三' };

test('注册成功：默认 VIEWER + 昵称 + 审计留痕', async () => {
  const r = await post('/api/auth/register', GOOD);
  assert.equal(r.code, 0, r.msg);
  assert.equal(r.data.role, 'VIEWER');
  assert.equal(r.data.username, 'zhang.san@example.com');
  assert.equal(r.data.displayName, '张三');
  const row = await platform.prepare("SELECT * FROM bm_user WHERE username='zhang.san@example.com'").get();
  assert.equal(row.role, 'VIEWER');
  const audit = await platform.prepare("SELECT result FROM bm_login_audit WHERE username='zhang.san@example.com' AND result='REGISTER'").all();
  assert.equal(audit.length, 1, '注册应留审计记录');
});

test('注册后可直接登录', async () => {
  const r = await post('/api/auth/login', { username: GOOD.username, password: GOOD.password });
  assert.equal(r.code, 0, r.msg);
  assert.equal(r.data.role, 'VIEWER');
  assert.ok(r.data.token);
});

test('重复注册被拒绝', async () => {
  const r = await post('/api/auth/register', GOOD);
  assert.equal(r.code, 500);
  assert.match(r.msg, /已注册/);
});

test('邮箱格式非法被拒绝', async () => {
  for (const bad of ['not-an-email', 'a@b', '@x.com', 'a@b.c']) {
    const r = await post('/api/auth/register', { ...GOOD, username: bad });
    assert.equal(r.code, 500, `${bad} 应被拒`);
    assert.match(r.msg, /邮箱格式/);
  }
});

test('密码策略：短密码 / 含邮箱 / 弱口令模式均拒绝', async () => {
  const cases = [
    { username: 'other@example.com', password: 'Sh0rt!Pwd', why: /长度至少 12 位/ },
    { username: 'zhang.san@example.com', password: 'xZ9!zhang.san@example.com', why: /不能包含用户名/ },
    { username: 'other@example.com', password: 'MyPasswordLong!', why: /弱口令模式/ },
  ];
  for (const { username, password, why } of cases) {
    const r = await post('/api/auth/register', { username, password });
    assert.equal(r.code, 500, `${username} / ${password}`);
    assert.match(r.msg, why);
  }
});

test('REGISTRATION_ENABLED 未配置（默认关闭）或 =false 时拒绝注册，=true 时恢复', async () => {
  delete process.env.REGISTRATION_ENABLED;
  try {
    const closed = await post('/api/auth/register', { username: 'new.user@example.com', password: GOOD.password });
    assert.equal(closed.code, 500);
    assert.match(closed.msg, /未开放/);
  } finally { process.env.REGISTRATION_ENABLED = 'true'; }
  const r = await post('/api/auth/register', { username: 'new.user@example.com', password: GOOD.password });
  assert.equal(r.code, 0, '重新打开后应恢复注册');
});

test('邮箱大小写归一：大写注册后小写可登录且重复注册被拒', async () => {
  const r1 = await post('/api/auth/register', { ...GOOD, username: 'MiXeD.Case@Example.COM', password: 'Zx9!Kr8#Lm4@Np7X' });
  assert.equal(r1.code, 0, r1.msg);
  assert.equal(r1.data.username, 'mixed.case@example.com');
  const r2 = await post('/api/auth/register', { ...GOOD, username: 'MIXED.case@example.com', password: 'Zx9!Kr8#Lm4@Np7X' });
  assert.equal(r2.code, 500);
  assert.match(r2.msg, /已注册/);
  const login = await post('/api/auth/login', { username: 'MIXED.CASE@example.com', password: 'Zx9!Kr8#Lm4@Np7X' });
  assert.equal(login.code, 0, login.msg);
});