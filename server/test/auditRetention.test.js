// 审计日志保留策略测试：90 天清理只删旧记录
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

process.env.LLM_API_KEY = '';
process.env.LLM_BACKUP_API_KEY = '';
process.env.EMBEDDING_TIMEOUT_MS = '1';

const dir = path.resolve('data-test', 'audit-retention');
process.env.DATA_DIR = dir;

let platform, ensureDatabases, cleanupLoginAudit, seedUsers;

before(async () => {
  ({ platform, ensureDatabases } = await import('../src/db.js'));
  const { seedDemoDbs } = await import('../src/seed/demo.js');
  const { seedPlatformData } = await import('../src/seed/platform.js');
  const auth = await import('../src/auth.js');
  cleanupLoginAudit = auth.cleanupLoginAudit;
  seedUsers = auth.seedUsers;
  await ensureDatabases();
  await platform.initSchema();
  await seedDemoDbs(true);
  await seedPlatformData(true);
  await seedUsers();
});

test('cleanupLoginAudit: 只删除超过保留期的记录，保留期内不动', async () => {
  await platform.prepare('DELETE FROM bm_login_audit').run();
  await platform.prepare('INSERT INTO bm_login_audit(username, ip, success, result, created_at) VALUES (?,?,?,?,?)')
    .run('old-user', '1.2.3.4', 1, 'SUCCESS', new Date(Date.now() - 91 * 86400 * 1000));
  await platform.prepare('INSERT INTO bm_login_audit(username, ip, success, result, created_at) VALUES (?,?,?,?,?)')
    .run('fresh-user', '5.6.7.8', 0, 'BAD_CREDENTIALS', new Date(Date.now() - 5 * 86400 * 1000));

  const deleted = await cleanupLoginAudit(90);
  assert.equal(deleted, 1, '应删除 1 条超期记录');

  const rows = await platform.prepare("SELECT username FROM bm_login_audit ORDER BY username").all();
  assert.deepEqual(rows.map(r => r.username), ['fresh-user'], '保留期内记录不应被删除');
});

test('cleanupLoginAudit: 非法/缺省天数回退 90', async () => {
  assert.equal(await cleanupLoginAudit(0), 0, '天数非法时按 90 执行，无超期记录则删 0 行');
  assert.equal(await cleanupLoginAudit(undefined), 0);
});