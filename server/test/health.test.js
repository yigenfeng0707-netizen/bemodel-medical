// 健康检查响应体：build 是部署工作流判定「本次 commit 的实例已在线」的依据（见 deploy.yml 的 wait 步）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { healthPayload } from '../src/health.js';
import { config } from '../src/config.js';

test('healthPayload: 携带构建标识 build 与 LLM 配置状态', () => {
  const body = healthPayload({ buildSha: '6d83e2207f', llmConfigured: true });
  assert.equal(body.code, 0);
  assert.equal(body.data.status, 'up');
  assert.equal(body.data.llm, 'configured');
  assert.equal(body.data.build, '6d83e2207f');
  assert.ok(Number.isFinite(Date.parse(body.data.time)));
});

test('healthPayload: 未注入构建标识时 build 为空串且字段仍在；LLM 未配置为 degraded', () => {
  const body = healthPayload({ buildSha: '', llmConfigured: false });
  assert.equal(body.data.llm, 'degraded');
  assert.ok(Object.hasOwn(body.data, 'build'));
  assert.equal(body.data.build, '');
});

test('healthPayload: 默认取 config.buildSha（进程启动时从 BUILD_SHA 读入）', () => {
  assert.equal(healthPayload().data.build, config.buildSha);
});
