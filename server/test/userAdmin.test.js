// 启动时账号运维覆盖测试：Secrets 格式校验 + 轮换/创建/删除落库生效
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

// 覆盖类测试前重置到初始 4 账号，避免测试间状态污染
async function resetUsers() {
  await platform.prepare('DELETE FROM bm_user').run();
  await seedUsers();
}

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
  await resetUsers();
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
  await resetUsers();
  await assert.rejects(
    () => userAdmin.applySecurityOverrides({ SECURITY_ROTATE_HASHES: 'viewer=nothash' }),
    /哈希格式非法/,
  );
  const users = await platform.prepare('SELECT username FROM bm_user ORDER BY username').all();
  assert.equal(users.length, 4, '校验失败时不得改动任何账号');
});

test('hashPassword: 生成 cost=12 的合规哈希', () => {
  const h = userAdmin.hashPassword('Xy9!abcdEfgh');
  assert.ok(userAdmin.parseRotateSpec(`viewer=${h}`).length === 1);
});

test('parseCreateSpec: 合法解析（role 省略默认 VIEWER / 显式角色 / 邮箱用户名）', () => {
  const H = NEW_HASH;
  const r = userAdmin.parseCreateSpec(`demo=${H}`);
  assert.deepEqual(r, [{ username: 'demo', role: 'VIEWER', hash: H }]);
  const multi = userAdmin.parseCreateSpec(`admin=ADMIN=${H}, demo=${H}`);
  assert.equal(multi.length, 2);
  assert.equal(multi[0].role, 'ADMIN');
  assert.equal(multi[1].role, 'VIEWER');
  const mail = userAdmin.parseCreateSpec(`a.b%test@x-cn.com=EDITOR=${H}`);
  assert.equal(mail[0].username, 'a.b%test@x-cn.com');
  assert.equal(mail[0].role, 'EDITOR');
});

test('parseCreateSpec: 非法格式 / 角色 / 冲突均拒绝', () => {
  assert.throws(() => userAdmin.parseCreateSpec('bad'), /片段非法/);
  assert.throws(() => userAdmin.parseCreateSpec(`demo=SUPERUSER=${NEW_HASH}`), /角色非法/);
  assert.throws(() => userAdmin.parseCreateSpec(`demo=nothash`), /哈希格式非法/);
  assert.throws(() => userAdmin.parseCreateSpec(`demo=${NEW_HASH},demo=${NEW_HASH}`), /重复/);
  assert.throws(() => userAdmin.parseCreateSpec('demo=' + NEW_HASH, [{ username: 'demo', hash: NEW_HASH }]), /创建与轮换/);
  assert.throws(() => userAdmin.parseCreateSpec('demo=' + NEW_HASH, [], ['demo']), /创建与删除/);
});

test('applySecurityOverrides: creates 落库生效（新插入 + UPSERT 对齐密码）', async () => {
  await resetUsers();
  const bcrypt = (await import('bcryptjs')).default;
  const h = userAdmin.hashPassword('Crea7e!UsersOk');
  const r = await userAdmin.applySecurityOverrides({
    SECURITY_CREATE_USERS: `newuser1=EDITOR=${h},newuser2=${h}`,
  });
  assert.equal(r.created.length, 2);
  assert.ok(r.created.every(c => c.upserted === 1));
  const row = await platform.prepare("SELECT * FROM bm_user WHERE username='newuser1'").get();
  assert.equal(row.role, 'EDITOR');
  assert.ok(bcrypt.compareSync('Crea7e!UsersOk', row.password_hash), '新账号密码哈希应可校验');
  // 第二次用不同密码 UPSERT：应覆盖密码（Secret 为真相源）
  const h2 = userAdmin.hashPassword('N3w!PasswordOk');
  const r2 = await userAdmin.applySecurityOverrides({ SECURITY_CREATE_USERS: `newuser1=VIEWER=${h2}` });
  assert.equal(r2.created[0].upserted, 1);
  const row2 = await platform.prepare("SELECT * FROM bm_user WHERE username='newuser1'").get();
  assert.equal(row2.role, 'VIEWER');
  assert.ok(bcrypt.compareSync('N3w!PasswordOk', row2.password_hash), 'UPSERT 应覆盖为新密码');
  assert.ok(!bcrypt.compareSync('Crea7e!UsersOk', row2.password_hash), '旧密码应失效');
});