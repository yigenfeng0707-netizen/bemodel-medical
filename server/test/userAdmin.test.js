// 启动时账号运维覆盖测试：Secrets 格式校验 + 轮换/删除落库生效
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

process.env.LLM_API_KEY = '';
process.env.LLM_BACKUP_API_KEY = '';
process.env.EMBEDDING_TIMEOUT_MS = '1';

const dir = path.resolve('data-test', 'user-admin');
process.env.DATA_DIR = dir;

let platform, ensureDatabases, seedPlatformData, seedUsers, userAdmin, auth;

before(async () => {
  ({ platform, ensureDatabases } = await import('../src/db.js'));
  const { seedDemoDbs } = await import('../src/seed/demo.js');
  ({ seedPlatformData } = await import('../src/seed/platform.js'));
  auth = await import('../src/auth.js');
  seedUsers = auth.seedUsers;
  userAdmin = await import('../src/userAdmin.js');
  await ensureDatabases();
  await platform.initSchema();
  await seedDemoDbs(true);
  await seedPlatformData(true);
  await seedUsers();
});

const NEW_HASH = '$2a$12$3V8FFttnRQl/3FhS4Ewq..g68NSklkYJz3fbwUjaUUjQkVVnMbpiy';

test('parseRotateSpec: 合法 spec 解析', () => {
  const r = userAdmin.parseRotateSpec(`viewer=${NEW_HASH}`);
  assert.deepEqual(r, [{ username: 'viewer', hash: NEW_HASH }]);
  const multi = userAdmin.parseRotateSpec(`admin=${NEW_HASH}, viewer=${NEW_HASH}`);
  assert.equal(multi.length, 2);
});

test('parseRotateSpec: 非法格式全部拒绝', () => {
  assert.throws(() => userAdmin.parseRotateSpec('viewer=nothash'), /哈希格式非法/);
  assert.throws(() => userAdmin.parseRotateSpec('viewer=$2a$10$' + 'a'.repeat(53)), /cost 须 ≥ 12/);
  assert.throws(() => userAdmin.parseRotateSpec('bad user=' + NEW_HASH), /用户名非法/);
  assert.throws(() => userAdmin.parseRotateSpec(`viewer=${NEW_HASH},viewer=${NEW_HASH}`), /重复/);
});

test('parseDeleteSpec: 非法用户名 / 与轮换列表冲突均拒绝', () => {
  assert.throws(() => userAdmin.parseDeleteSpec('bad user'), /用户名非法/);
  assert.throws(() => userAdmin.parseDeleteSpec('viewer', [{ username: 'viewer', hash: NEW_HASH }]), /同时出现/);
});

test('applySecurityOverrides: 无配置时跳过', async () => {
  const r = await userAdmin.applySecurityOverrides({});
  assert.equal(r.skipped, true);
  assert.deepEqual(r.rotated, []);
});

test('applySecurityOverrides: 轮换+删除落库生效', async () => {
  const bcrypt = (await import('bcryptjs')).default;
  const freshHash = userAdmin.hashPassword('Verify9!Rotate');
  const r = await userAdmin.applySecurityOverrides({
    SECURITY_ROTATE_HASHES: `viewer=${freshHash}`,
    SECURITY_DELETE_USERS: 'admin,modeler,reviewer',
  });
  assert.deepEqual(r.rotated, [{ username: 'viewer', matched: 1 }]);
  assert.deepEqual(r.deleted.map(d => d.username).sort(), ['admin', 'modeler', 'reviewer']);

  const users = await platform.prepare('SELECT username FROM bm_user ORDER BY username').all();
  assert.deepEqual(users.map(u => u.username), ['viewer']);

  const row = await platform.prepare("SELECT * FROM bm_user WHERE username='viewer'").get();
  assert.ok(bcrypt.compareSync('Verify9!Rotate', row.password_hash), '新哈希应可校验新口令');
  assert.ok(!bcrypt.compareSync('viewer123', row.password_hash), '旧口令应失效');
  assert.equal(auth.parseToken(auth.issueToken(row))?.sub, 'viewer');
  assert.equal(auth.parseToken(auth.issueToken(row))?.role, 'VIEWER');
});

test('applySecurityOverrides: 非法配置 fail-closed 拒绝执行', async () => {
  await assert.rejects(
    () => userAdmin.applySecurityOverrides({ SECURITY_ROTATE_HASHES: 'viewer=nothash' }),
    /哈希格式非法/,
  );
  const users = await platform.prepare('SELECT username FROM bm_user ORDER BY username').all();
  assert.deepEqual(users.map(u => u.username), ['viewer'], '校验失败时不得改动任何账号');
});

test('hashPassword: 生成 cost=12 的合规哈希', () => {
  const h = userAdmin.hashPassword('Xy9!abcdEfgh');
  assert.ok(userAdmin.parseRotateSpec(`viewer=${h}`).length === 1);
});